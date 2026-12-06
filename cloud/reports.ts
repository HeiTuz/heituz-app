import { randomUUID } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import { bearer } from './app.js';
import type { CloudAuth } from './auth.js';
import { CloudError } from './errors.js';
import type { CloudStore } from './store.js';

export const ABUSE_REPORT_SCOPE = 'abuse-report';
export const ACCOUNT_SUSPENSION_SCOPE = 'account-suspension';

export const reportStatusSchema = z.enum(['open', 'reviewing', 'resolved', 'dismissed']);
export type ReportStatus = z.infer<typeof reportStatusSchema>;

export const reportActionSchema = z.enum(['none', 'warn', 'suspend']);
export type ReportAction = z.infer<typeof reportActionSchema>;

export const submitReportInputSchema = z.object({
  reason: z.string().trim().min(1).max(200),
  jobId: z.string().trim().min(1).max(120).optional(),
  detail: z.string().trim().max(1000).optional(),
});

export const abuseReportSchema = z.object({
  reportId: z.string(),
  accountId: z.string(),
  targetJobId: z.string().nullable(),
  reason: z.string(),
  detail: z.string().nullable(),
  status: reportStatusSchema,
  createdAt: z.number(),
  reviewedAt: z.number().nullable(),
  reviewedBy: z.string().nullable(),
  resolution: z.string().nullable(),
  action: reportActionSchema.nullable(),
});
export type AbuseReport = z.infer<typeof abuseReportSchema>;

export const accountSuspensionSchema = z.object({
  accountId: z.string(),
  active: z.boolean(),
  reason: z.string(),
  operatorId: z.string(),
  reportId: z.string().nullable(),
  suspendedAt: z.number(),
  liftedAt: z.number().nullable(),
  liftedBy: z.string().nullable(),
});
export type AccountSuspension = z.infer<typeof accountSuspensionSchema>;

export function isAccountSuspended(store: CloudStore, accountId: string): boolean {
  const row = store.get(ACCOUNT_SUSPENSION_SCOPE, accountId, accountSuspensionSchema);
  return Boolean(row?.active);
}

export function assertAccountNotSuspended(store: CloudStore, accountId: string): void {
  if (isAccountSuspended(store, accountId)) {
    throw new CloudError('CLOUD_ACCOUNT_SUSPENDED', 403);
  }
}

export function submitAbuseReport(
  store: CloudStore,
  accountId: string,
  rawInput: unknown,
  now: () => number = Date.now,
): { readonly reportId: string; readonly status: 'open'; readonly createdAt: number } {
  const input = submitReportInputSchema.parse(rawInput);
  const reportId = randomUUID();
  const createdAt = now();
  const record: AbuseReport = {
    reportId,
    accountId,
    targetJobId: input.jobId ?? null,
    reason: input.reason,
    detail: input.detail?.trim() ? input.detail.trim() : null,
    status: 'open',
    createdAt,
    reviewedAt: null,
    reviewedBy: null,
    resolution: null,
    action: null,
  };
  store.insert(ABUSE_REPORT_SCOPE, reportId, record);
  return { reportId, status: 'open', createdAt };
}

export interface SuspendAccountInput {
  readonly accountId: string;
  readonly reason: string;
  readonly operatorId: string;
  readonly reportId?: string | null;
}

export function suspendAccount(
  store: CloudStore,
  input: SuspendAccountInput,
  now: () => number = Date.now,
): AccountSuspension {
  const reason = input.reason.trim();
  const operatorId = input.operatorId.trim();
  if (!reason) throw new CloudError('CLOUD_SUSPENSION_REASON_REQUIRED', 400);
  if (!operatorId) throw new CloudError('CLOUD_OPERATOR_REQUIRED', 403);
  return store.transaction(() => {
    const record: AccountSuspension = {
      accountId: input.accountId,
      active: true,
      reason,
      operatorId,
      reportId: input.reportId ?? null,
      suspendedAt: now(),
      liftedAt: null,
      liftedBy: null,
    };
    store.put(ACCOUNT_SUSPENSION_SCOPE, input.accountId, record);
    store.removeWhere('device-session', 'accountId', [input.accountId]);
    return record;
  });
}

export function unsuspendAccount(
  store: CloudStore,
  input: { readonly accountId: string; readonly operatorId: string; readonly reason?: string },
  now: () => number = Date.now,
): AccountSuspension {
  const operatorId = input.operatorId.trim();
  if (!operatorId) throw new CloudError('CLOUD_OPERATOR_REQUIRED', 403);
  return store.transaction(() => {
    const existing = store.get(ACCOUNT_SUSPENSION_SCOPE, input.accountId, accountSuspensionSchema);
    if (!existing) throw new CloudError('CLOUD_SUSPENSION_NOT_FOUND', 404);
    const updated: AccountSuspension = {
      ...existing,
      active: false,
      liftedAt: now(),
      liftedBy: operatorId,
      ...(input.reason?.trim() ? { reason: `${existing.reason} (lifted: ${input.reason.trim()})` } : {}),
    };
    store.put(ACCOUNT_SUSPENSION_SCOPE, input.accountId, updated);
    return updated;
  });
}

export interface ReviewReportInput {
  readonly reportId: string;
  readonly status: Exclude<ReportStatus, 'open'>;
  readonly operatorId: string;
  readonly action?: ReportAction;
  readonly resolution?: string;
}

export function reviewAbuseReport(
  store: CloudStore,
  input: ReviewReportInput,
  now: () => number = Date.now,
): { readonly report: AbuseReport; readonly suspension: AccountSuspension | null } {
  const operatorId = input.operatorId.trim();
  if (!operatorId) throw new CloudError('CLOUD_OPERATOR_REQUIRED', 403);
  return store.transaction(() => {
    const existing = store.get(ABUSE_REPORT_SCOPE, input.reportId, abuseReportSchema);
    if (!existing) throw new CloudError('CLOUD_REPORT_NOT_FOUND', 404);
    const action = input.action ?? 'none';
    const resolution = input.resolution?.trim() ? input.resolution.trim() : existing.resolution;
    const updated: AbuseReport = {
      ...existing,
      status: input.status,
      reviewedAt: now(),
      reviewedBy: operatorId,
      resolution,
      action,
    };
    store.put(ABUSE_REPORT_SCOPE, input.reportId, updated);
    const suspension = action === 'suspend'
      ? suspendAccount(store, {
          accountId: existing.accountId,
          reason: resolution ?? `report:${existing.reason}`,
          operatorId,
          reportId: existing.reportId,
        }, now)
      : null;
    return { report: updated, suspension };
  });
}

export function listAbuseReports(store: CloudStore, status?: ReportStatus): AbuseReport[] {
  const rows = store.list(ABUSE_REPORT_SCOPE, abuseReportSchema);
  const filtered = status ? rows.filter(row => row.status === status) : rows;
  return filtered.sort((a, b) => b.createdAt - a.createdAt || a.reportId.localeCompare(b.reportId));
}

export function listAccountSuspensions(store: CloudStore, activeOnly = false): AccountSuspension[] {
  const rows = store.list(ACCOUNT_SUSPENSION_SCOPE, accountSuspensionSchema);
  const filtered = activeOnly ? rows.filter(row => row.active) : rows;
  return filtered.sort((a, b) => b.suspendedAt - a.suspendedAt || a.accountId.localeCompare(b.accountId));
}

export function mountCloudReports(
  app: express.Express,
  auth: CloudAuth,
  store: CloudStore,
  now: () => number = Date.now,
) {
  app.post('/v1/reports', (req, res) => {
    const accountId = auth.account(bearer(req.headers.authorization));
    res.status(201).json(submitAbuseReport(store, accountId, req.body, now));
  });
}
