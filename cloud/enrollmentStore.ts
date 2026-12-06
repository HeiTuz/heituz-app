import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ENROLLMENT_ATTEMPTS_LIMIT,
  ENROLLMENT_SHEET_BYTES_TTL_MS,
  ENROLLMENT_SHEETS_LIMIT,
  enrollmentSheetMetadataSchema,
  type EnrollmentAllowanceSummary,
  type EnrollmentModerationResult,
  type EnrollmentSheetKind,
  type EnrollmentSheetMetadata,
} from '../shared/cloud/enrollment.js';
import { jobSchema } from './jobStore.js';
import { CloudError } from './errors.js';
import type { CloudStore } from './store.js';
import { readTombstonesForAccount, type AccountTombstone } from './tombstone.js';

export const ENROLLMENT_ALLOWANCE_SCOPE = 'enrollment-allowance';
export const ENROLLMENT_SHEET_SCOPE = 'enrollment-sheet';
export const ENROLLMENT_SHEET_BYTES_SCOPE = 'enrollment-sheet-bytes';

export function enrollmentRevision(store: CloudStore, accountId: string): string {
  return store.get('enrollment-revision', accountId, z.string()) ?? '';
}

export const enrollmentAllowanceRecordSchema = z.object({
  accountId: z.string().min(1),
  enrollmentSheetsUsed: z.number().int().nonnegative(),
  enrollmentAttemptsUsed: z.number().int().nonnegative(),
  updatedAt: z.number(),
}).strict();
export type EnrollmentAllowanceRecord = z.infer<typeof enrollmentAllowanceRecordSchema>;

export const enrollmentSheetBytesRecordSchema = z.object({
  sheetId: z.string().min(1),
  accountId: z.string().min(1),
  b64: z.string().min(1),
  contentType: z.string().min(1),
  resultHash: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  createdAt: z.number(),
  expiresAt: z.number(),
}).strict();

function toSummary(sheetsUsed: number, attemptsUsed: number): EnrollmentAllowanceSummary {
  return {
    sheetsUsed,
    sheetsLimit: ENROLLMENT_SHEETS_LIMIT,
    attemptsUsed,
    attemptsLimit: ENROLLMENT_ATTEMPTS_LIMIT,
    remainingSheets: Math.max(0, ENROLLMENT_SHEETS_LIMIT - sheetsUsed),
    remainingAttempts: Math.max(0, ENROLLMENT_ATTEMPTS_LIMIT - attemptsUsed),
  };
}

function effectiveCounts(store: CloudStore, accountId: string): { sheetsUsed: number; attemptsUsed: number } {
  const existing = store.get(ENROLLMENT_ALLOWANCE_SCOPE, accountId, enrollmentAllowanceRecordSchema);
  let sheetsUsed = existing?.enrollmentSheetsUsed ?? 0;
  let attemptsUsed = existing?.enrollmentAttemptsUsed ?? 0;
  for (const tombstone of readTombstonesForAccount(store, accountId)) {
    sheetsUsed = Math.max(sheetsUsed, tombstone.enrollmentSheetsUsed, tombstone.enrollmentCount);
    attemptsUsed = Math.max(attemptsUsed, tombstone.enrollmentAttemptsUsed);
  }
  return { sheetsUsed, attemptsUsed };
}

export function getEnrollmentAllowance(store: CloudStore, accountId: string): EnrollmentAllowanceSummary {
  const { sheetsUsed, attemptsUsed } = effectiveCounts(store, accountId);
  const summary = toSummary(sheetsUsed, attemptsUsed);
  const activeJobs = store.listWhere('job', 'accountId', [accountId], jobSchema).filter(job =>
    job.enrollment?.isSheet && job.chargeCredits === 0 && job.settlement === 'held' &&
    job.state !== 'reserved' && !getEnrollmentSheet(store, accountId, job.id)).length;
  const direct = store.listWhere('enrollment-direct', 'accountId', [accountId], z.object({ claimed: z.boolean() })).filter(slot => slot.claimed).length;
  return { ...summary, remainingSheets: Math.max(0, summary.remainingSheets - activeJobs - direct) };
}

export function extractEnrollmentAllowanceForTombstone(store: CloudStore, accountId: string) {
  const { sheetsUsed, attemptsUsed } = effectiveCounts(store, accountId);
  return { enrollmentSheetsUsed: sheetsUsed, enrollmentAttemptsUsed: attemptsUsed };
}

export function seedEnrollmentAllowanceFromTombstone(
  store: CloudStore,
  accountId: string,
  tombstone: AccountTombstone,
  nowMs: number,
): void {
  const sheets = Math.max(tombstone.enrollmentSheetsUsed, tombstone.enrollmentCount);
  const attempts = tombstone.enrollmentAttemptsUsed;
  if (sheets === 0 && attempts === 0) return;
  const existing = store.get(ENROLLMENT_ALLOWANCE_SCOPE, accountId, enrollmentAllowanceRecordSchema);
  store.put(ENROLLMENT_ALLOWANCE_SCOPE, accountId, {
    accountId,
    enrollmentSheetsUsed: Math.max(existing?.enrollmentSheetsUsed ?? 0, sheets),
    enrollmentAttemptsUsed: Math.max(existing?.enrollmentAttemptsUsed ?? 0, attempts),
    updatedAt: nowMs,
  });
}

export function claimEnrollmentAttempt(
  store: CloudStore,
  accountId: string,
  nowMs: number,
  enforceFreeLimits = true,
): EnrollmentAllowanceSummary {
  return store.transaction(() => {
    const { sheetsUsed, attemptsUsed } = effectiveCounts(store, accountId);
    if (enforceFreeLimits) {
      if (getEnrollmentAllowance(store, accountId).remainingSheets <= 0) throw new CloudError('ENROLLMENT_SHEET_LIMIT_EXCEEDED', 429);
      if (attemptsUsed >= ENROLLMENT_ATTEMPTS_LIMIT) throw new CloudError('ENROLLMENT_ATTEMPT_LIMIT_EXCEEDED', 429);
    }
    const nextAttempts = attemptsUsed + 1;
    store.put(ENROLLMENT_ALLOWANCE_SCOPE, accountId, {
      accountId,
      enrollmentSheetsUsed: sheetsUsed,
      enrollmentAttemptsUsed: nextAttempts,
      updatedAt: nowMs,
    });
    return toSummary(sheetsUsed, nextAttempts);
  });
}

export function incrementEnrollmentSheetsUsed(store: CloudStore, accountId: string, nowMs: number): EnrollmentAllowanceSummary {
  return store.transaction(() => {
    const { sheetsUsed, attemptsUsed } = effectiveCounts(store, accountId);
    const nextSheets = sheetsUsed + 1;
    store.put(ENROLLMENT_ALLOWANCE_SCOPE, accountId, {
      accountId,
      enrollmentSheetsUsed: nextSheets,
      enrollmentAttemptsUsed: attemptsUsed,
      updatedAt: nowMs,
    });
    return toSummary(nextSheets, attemptsUsed);
  });
}

export function listEnrollmentSheets(store: CloudStore, accountId: string): EnrollmentSheetMetadata[] {
  return store.listWhere(ENROLLMENT_SHEET_SCOPE, 'accountId', [accountId], enrollmentSheetMetadataSchema)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function getEnrollmentSheet(store: CloudStore, accountId: string, sheetId: string): EnrollmentSheetMetadata | undefined {
  const sheet = store.get(ENROLLMENT_SHEET_SCOPE, sheetId, enrollmentSheetMetadataSchema);
  return sheet && sheet.accountId === accountId ? sheet : undefined;
}

export interface SaveEnrollmentSheetInput {
  readonly sheetId: string;
  readonly accountId: string;
  readonly kind: EnrollmentSheetKind;
  readonly templateVersion: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly moderationResult: EnrollmentModerationResult;
  readonly minorRisk: boolean;
  readonly nowMs: number;
  readonly incrementSheetsUsed?: boolean;
}

export function saveEnrollmentSheet(store: CloudStore, input: SaveEnrollmentSheetInput): EnrollmentSheetMetadata {
  const resultHash = createHash('sha256').update(input.bytes).digest('hex');
  const expiresAt = input.nowMs + ENROLLMENT_SHEET_BYTES_TTL_MS;
  const metadata: EnrollmentSheetMetadata = {
    id: input.sheetId,
    accountId: input.accountId,
    kind: input.kind,
    templateVersion: input.templateVersion,
    resultHash,
    moderationResult: input.moderationResult,
    minorRisk: input.minorRisk,
    createdAt: input.nowMs,
    expiresAt,
  };
  return store.transaction(() => {
    const existing = getEnrollmentSheet(store, input.accountId, input.sheetId);
    if (existing) {
      if (existing.resultHash !== resultHash) throw new CloudError('CLOUD_RESULT_CONFLICT');
      return existing;
    }
    store.put(ENROLLMENT_SHEET_SCOPE, input.sheetId, metadata);
    store.put(ENROLLMENT_SHEET_BYTES_SCOPE, input.sheetId, {
      sheetId: input.sheetId,
      accountId: input.accountId,
      b64: Buffer.from(input.bytes).toString('base64'),
      contentType: input.contentType,
      resultHash,
      size: input.bytes.byteLength,
      createdAt: input.nowMs,
      expiresAt,
    });
    if (input.incrementSheetsUsed !== false) {
      incrementEnrollmentSheetsUsed(store, input.accountId, input.nowMs);
    }
    return metadata;
  });
}

export function readEnrollmentSheetBytes(store: CloudStore, accountId: string, sheetId: string, nowMs: number) {
  const sheet = getEnrollmentSheet(store, accountId, sheetId);
  if (!sheet) return undefined;
  const record = store.get(ENROLLMENT_SHEET_BYTES_SCOPE, sheetId, enrollmentSheetBytesRecordSchema);
  if (!record || record.accountId !== accountId || record.expiresAt <= nowMs) return undefined;
  const bytes = Buffer.from(record.b64, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== record.resultHash) {
    throw new CloudError('CLOUD_RESULT_CORRUPT', 500);
  }
  return { bytes, contentType: record.contentType, resultHash: record.resultHash, expiresAt: record.expiresAt };
}

export function ackSheetDownload(store: CloudStore, accountId: string, sheetId: string, nowMs = Date.now()) {
  return store.transaction(() => {
    const sheet = store.get(ENROLLMENT_SHEET_SCOPE, sheetId, enrollmentSheetMetadataSchema);
    if (!sheet || sheet.accountId !== accountId) throw new CloudError('ENROLLMENT_SHEET_NOT_FOUND', 404);
    store.remove(ENROLLMENT_SHEET_BYTES_SCOPE, sheetId);
    const downloadedAt = sheet.downloadedAt ?? nowMs;
    store.put(ENROLLMENT_SHEET_SCOPE, sheetId, { ...sheet, downloadedAt });
    return { deleted: true as const, sheetId, downloadedAt };
  });
}

export function sweepExpiredSheetBytes(store: CloudStore, nowMs = Date.now()): number {
  return store.removeExpired(ENROLLMENT_SHEET_BYTES_SCOPE, nowMs);
}

export function deleteEnrollment(store: CloudStore, accountId: string) {
  return store.transaction(() => {
    store.put('enrollment-revision', accountId, randomUUID());
    store.removeWhere('enrollment-direct', 'accountId', [accountId]);
    const deletedSheets = store.removeWhere(ENROLLMENT_SHEET_SCOPE, 'accountId', [accountId]);
    const deletedBytes = store.removeWhere(ENROLLMENT_SHEET_BYTES_SCOPE, 'accountId', [accountId]);
    return { deleted: true as const, deletedSheets, deletedBytes };
  });
}

export function verifySheetForStyle(
  store: CloudStore,
  accountId: string,
  sheetId: string,
  expectedHash: string,
): EnrollmentSheetMetadata {
  const sheet = store.get(ENROLLMENT_SHEET_SCOPE, sheetId, enrollmentSheetMetadataSchema);
  if (!sheet) throw new CloudError('ENROLLMENT_SHEET_NOT_FOUND', 404);
  if (sheet.accountId !== accountId) throw new CloudError('ENROLLMENT_SHEET_FORBIDDEN', 403);
  if (sheet.moderationResult !== 'allow') throw new CloudError('CONTENT_POLICY_REJECTED', 403);
  const normalized = expectedHash.trim().toLowerCase();
  if (!normalized || sheet.resultHash !== normalized) {
    throw new CloudError('ENROLLMENT_SHEET_HASH_MISMATCH', 400);
  }
  return sheet;
}
