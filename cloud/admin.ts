import { randomUUID, timingSafeEqual } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import {
  adminCreditGrantSchema,
  adminUpdateMemberSchema,
  memberRoleSchema,
  memberStatusSchema,
  type MemberProfile,
} from '../shared/cloud/members.js';
import { renderAdminHtml } from './adminUi.js';
import { bearer } from './app.js';
import type { CloudAuth } from './auth.js';
import { STORE_PURCHASE_SCOPE, storePurchaseSchema, type MobileIapService } from './billing/mobileIap.js';
import { countAccountRefunds } from './deviceAttestation.js';
import { CloudError } from './errors.js';
import { jobSchema } from './jobStore.js';
import {
  getMemberProfile,
  listAdminAuditLogs,
  listMemberProfiles,
  MEMBER_PROFILE_SCOPE,
  recordAdminAudit,
  syncMemberStatus,
} from './members.js';
import {
  ABUSE_REPORT_SCOPE,
  abuseReportSchema,
  ACCOUNT_SUSPENSION_SCOPE,
  accountSuspensionSchema,
  listAbuseReports,
  reportActionSchema,
  reportStatusSchema,
  reviewAbuseReport,
  suspendAccount,
  unsuspendAccount,
} from './reports.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';
import { bucketSchema, entrySchema } from './walletSchema.js';

export interface AdminDeps {
  readonly auth: CloudAuth;
  readonly store: CloudStore;
  readonly wallet: CloudWallet;
  readonly mobileIap?: MobileIapService | undefined;
  readonly adminToken?: string | undefined;
  readonly now?: (() => number) | undefined;
}

function safeTokenEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function resolveAdminOperator(
  req: express.Request,
  auth: CloudAuth,
  store: CloudStore,
  adminToken?: string,
): { readonly operatorId: string; readonly actorAccountId: string | null } {
  const headerToken = req.header('x-admin-token')?.trim();
  const authHeader = req.headers.authorization;
  if (adminToken && headerToken && safeTokenEqual(headerToken, adminToken)) {
    return { operatorId: 'admin-token', actorAccountId: null };
  }
  if (!authHeader?.startsWith('Bearer ')) {
    if (headerToken) throw new CloudError('CLOUD_ADMIN_REQUIRED', 403);
    throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
  }
  const token = bearer(authHeader);
  if (adminToken && safeTokenEqual(token, adminToken)) {
    return { operatorId: 'admin-token', actorAccountId: null };
  }
  const accountId = auth.account(token);
  const profile = getMemberProfile(store, accountId);
  if (profile?.role !== 'admin') throw new CloudError('CLOUD_ADMIN_REQUIRED', 403);
  return { operatorId: `admin:${accountId}`, actorAccountId: accountId };
}

function buildOverview(deps: AdminDeps) {
  const members = listMemberProfiles(deps.store);
  const reports = listAbuseReports(deps.store);
  const openReports = reports.filter(r => r.status === 'open' || r.status === 'reviewing').length;
  let activeMembers = 0, suspendedMembers = 0, adminCount = 0, betaCount = 0;
  let activeSubscriptions = 0, totalAvailableCredits = 0, totalRefunds = 0;
  for (const m of members) {
    if (m.status === 'suspended') suspendedMembers++;
    else if (m.status === 'active') activeMembers++;
    if (m.role === 'admin') adminCount++;
    else if (m.role === 'beta') betaCount++;
    totalAvailableCredits += deps.wallet.balance(m.accountId).available;
    totalRefunds += countAccountRefunds(deps.store, m.accountId);
    if (deps.mobileIap?.activeSubscription(m.accountId)) activeSubscriptions++;
  }
  return {
    totalMembers: members.length, activeMembers, suspendedMembers,
    adminCount, betaCount, openReports, activeSubscriptions, totalAvailableCredits, totalRefunds,
  };
}

function filterMembers(deps: AdminDeps, query: express.Request['query']) {
  const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
  const role = typeof query.role === 'string' && query.role ? memberRoleSchema.parse(query.role) : undefined;
  const status = typeof query.status === 'string' && query.status ? memberStatusSchema.parse(query.status) : undefined;
  const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50) || 50));
  const offset = Math.max(0, Number(query.offset ?? 0) || 0);
  const filtered = listMemberProfiles(deps.store)
    .filter(m => !role || m.role === role)
    .filter(m => !status || m.status === status)
    .filter(m => !q || m.accountId.toLowerCase().includes(q)
      || (m.email?.toLowerCase().includes(q) ?? false)
      || m.displayName.toLowerCase().includes(q))
    .sort((a, b) => b.lastLoginAt - a.lastLoginAt);
  const items = filtered.slice(offset, offset + limit).map(m => ({
    ...m,
    available: deps.wallet.balance(m.accountId).available,
    refundCount: countAccountRefunds(deps.store, m.accountId),
    activeSubscription: deps.mobileIap?.activeSubscription(m.accountId) ?? null,
  }));
  return { total: filtered.length, items };
}

function buildMemberDetail(deps: AdminDeps, accountId: string) {
  const member = getMemberProfile(deps.store, accountId);
  if (!member) throw new CloudError('MEMBER_NOT_FOUND', 404);
  const balance = deps.wallet.balance(accountId);
  const buckets = deps.store.listWhere('bucket', 'accountId', [accountId], bucketSchema);
  const recentLedger = deps.store.listWhere('ledger', 'accountId', [accountId], entrySchema).slice(-30).reverse();
  const suspension = deps.store.get(ACCOUNT_SUSPENSION_SCOPE, accountId, accountSuspensionSchema) ?? null;
  const refundCount = countAccountRefunds(deps.store, accountId);
  const activeSubscription = deps.mobileIap?.activeSubscription(accountId) ?? null;
  const storePurchases = deps.store.listWhere(STORE_PURCHASE_SCOPE, 'accountId', [accountId], storePurchaseSchema);
  const reports = listAbuseReports(deps.store).filter(r => r.accountId === accountId);
  const jobCount = deps.store.listWhere('job', 'accountId', [accountId], jobSchema).length;
  const auditLogs = listAdminAuditLogs(deps.store, 100).filter(l => l.targetAccountId === accountId);
  return {
    member, balance, buckets, recentLedger, suspension,
    refundCount, activeSubscription, storePurchases, reports, jobCount, auditLogs,
  };
}

function assertCanDeactivateAdmin(store: CloudStore, actorAccountId: string | null, targetAccountId: string): void {
  if (actorAccountId === targetAccountId) throw new CloudError('CLOUD_ADMIN_LAST_ADMIN', 409);
  const existing = getMemberProfile(store, targetAccountId);
  if (existing?.role !== 'admin' || existing.status !== 'active') return;
  const activeAdmins = listMemberProfiles(store).filter(m => m.role === 'admin' && m.status === 'active').length;
  if (activeAdmins <= 1) throw new CloudError('CLOUD_ADMIN_LAST_ADMIN', 409);
}

function updateMemberByAdmin(
  deps: AdminDeps,
  accountId: string,
  operator: { readonly operatorId: string; readonly actorAccountId: string | null },
  rawInput: unknown,
  nowMs: number,
): MemberProfile {
  const input = adminUpdateMemberSchema.parse(rawInput);
  return deps.store.transaction(() => {
    const existing = getMemberProfile(deps.store, accountId);
    if (!existing) throw new CloudError('MEMBER_NOT_FOUND', 404);
    if (input.role && input.role !== 'admin' && existing.role === 'admin') {
      assertCanDeactivateAdmin(deps.store, operator.actorAccountId, accountId);
    }
    const updated: MemberProfile = {
      ...existing,
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.adminNote !== undefined ? { adminNote: input.adminNote } : {}),
      updatedAt: nowMs,
    };
    deps.store.put(MEMBER_PROFILE_SCOPE, accountId, updated);
    recordAdminAudit(deps.store, {
      operatorId: operator.operatorId,
      action: 'member.update',
      targetAccountId: accountId,
      detail: JSON.stringify(input),
    }, () => nowMs);
    return updated;
  });
}

function suspendMemberByAdmin(
  deps: AdminDeps,
  accountId: string,
  operator: { readonly operatorId: string; readonly actorAccountId: string | null },
  reason: string,
  now: () => number,
) {
  return deps.store.transaction(() => {
    assertCanDeactivateAdmin(deps.store, operator.actorAccountId, accountId);
    const suspension = suspendAccount(deps.store, { accountId, reason, operatorId: operator.operatorId }, now);
    syncMemberStatus(deps.store, accountId, 'suspended', now());
    recordAdminAudit(deps.store, { operatorId: operator.operatorId, action: 'member.suspend', targetAccountId: accountId, detail: reason }, now);
    return suspension;
  });
}

function reviewReportByAdmin(
  deps: AdminDeps,
  reportId: string,
  operator: { readonly operatorId: string; readonly actorAccountId: string | null },
  rawBody: unknown,
  now: () => number,
) {
  const body = z.object({
    status: reportStatusSchema.exclude(['open']),
    action: reportActionSchema.optional(),
    resolution: z.string().trim().max(500).optional(),
  }).parse(rawBody);
  return deps.store.transaction(() => {
    if (body.action === 'suspend') {
      const target = deps.store.get(ABUSE_REPORT_SCOPE, reportId, abuseReportSchema);
      if (target) assertCanDeactivateAdmin(deps.store, operator.actorAccountId, target.accountId);
    }
    const reviewed = reviewAbuseReport(deps.store, {
      reportId, status: body.status, operatorId: operator.operatorId,
      ...(body.action ? { action: body.action } : {}),
      ...(body.resolution ? { resolution: body.resolution } : {}),
    }, now);
    if (body.action === 'suspend') syncMemberStatus(deps.store, reviewed.report.accountId, 'suspended', now());
    recordAdminAudit(deps.store, {
      operatorId: operator.operatorId, action: 'report.review', targetAccountId: reviewed.report.accountId,
      detail: `${reportId} -> ${body.status} (${body.action ?? 'none'})`,
    }, now);
    return reviewed;
  });
}

function mountMemberAdminEndpoints(app: express.Express, deps: AdminDeps, now: () => number): void {
  const admin = (req: express.Request) => resolveAdminOperator(req, deps.auth, deps.store, deps.adminToken);

  app.get('/v1/admin/overview', (req, res) => {
    admin(req);
    res.json(buildOverview(deps));
  });

  app.get('/v1/admin/members', (req, res) => {
    admin(req);
    res.json(filterMembers(deps, req.query));
  });

  app.get('/v1/admin/members/:accountId', (req, res) => {
    admin(req);
    res.json(buildMemberDetail(deps, z.string().min(1).parse(req.params.accountId)));
  });

  app.patch('/v1/admin/members/:accountId', (req, res) => {
    const op = admin(req);
    const accountId = z.string().min(1).parse(req.params.accountId);
    res.json({ member: updateMemberByAdmin(deps, accountId, op, req.body, now()) });
  });
}

function mountModerationAdminEndpoints(app: express.Express, deps: AdminDeps, now: () => number): void {
  const admin = (req: express.Request) => resolveAdminOperator(req, deps.auth, deps.store, deps.adminToken);

  app.post('/v1/admin/members/:accountId/suspend', (req, res) => {
    const op = admin(req);
    const accountId = z.string().min(1).parse(req.params.accountId);
    const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).parse(req.body);
    res.json({ suspension: suspendMemberByAdmin(deps, accountId, op, reason, now) });
  });

  app.post('/v1/admin/members/:accountId/unsuspend', (req, res) => {
    const op = admin(req);
    const accountId = z.string().min(1).parse(req.params.accountId);
    const { reason } = z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const suspension = unsuspendAccount(deps.store, { accountId, operatorId: op.operatorId, ...(reason ? { reason } : {}) }, now);
    syncMemberStatus(deps.store, accountId, 'active', now());
    recordAdminAudit(deps.store, { operatorId: op.operatorId, action: 'member.unsuspend', targetAccountId: accountId, detail: reason ?? '' }, now);
    res.json({ suspension });
  });

  app.post('/v1/admin/members/:accountId/credits/grant', (req, res) => {
    const op = admin(req);
    const accountId = z.string().min(1).parse(req.params.accountId);
    if (!getMemberProfile(deps.store, accountId)) throw new CloudError('MEMBER_NOT_FOUND', 404);
    const input = adminCreditGrantSchema.parse(req.body);
    const expiresAt = now() + input.expiresInDays * 86400_000;
    const bucket = deps.wallet.grant({
      accountId, source: 'compensation', reason: input.reason, operatorId: op.operatorId,
      amount: input.amount, expiresAt, idempotencyKey: `admin-grant:${randomUUID()}`,
    });
    recordAdminAudit(deps.store, {
      operatorId: op.operatorId, action: 'member.credit_grant', targetAccountId: accountId,
      detail: `${input.amount} credits (${input.reason})`,
    }, now);
    res.json({ bucket, balance: deps.wallet.balance(accountId) });
  });
}

export function mountAdminRoutes(app: express.Express, deps: AdminDeps): void {
  const now = deps.now ?? Date.now;
  const admin = (req: express.Request) => resolveAdminOperator(req, deps.auth, deps.store, deps.adminToken);

  app.get('/admin', (_req, res) => {
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    }).send(renderAdminHtml());
  });

  mountMemberAdminEndpoints(app, deps, now);
  mountModerationAdminEndpoints(app, deps, now);

  app.get('/v1/admin/reports', (req, res) => {
    admin(req);
    const raw = typeof req.query.status === 'string' && req.query.status ? reportStatusSchema.parse(req.query.status) : undefined;
    res.json({ items: listAbuseReports(deps.store, raw) });
  });

  app.post('/v1/admin/reports/:reportId/review', (req, res) => {
    const op = admin(req);
    const reportId = z.string().min(1).parse(req.params.reportId);
    res.json(reviewReportByAdmin(deps, reportId, op, req.body, now));
  });

  app.get('/v1/admin/audit', (req, res) => {
    admin(req);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
    res.json({ items: listAdminAuditLogs(deps.store, limit) });
  });
}
