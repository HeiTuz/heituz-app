import { z } from 'zod';
import {
  DAILY_FREE_REGRANT_SCOPE,
  kstDateKey,
  regrantDaySchema,
  regrantJobSchema,
  regrantMonthSchema,
} from './dailyFree.js';
import { STORE_PURCHASE_SCOPE, STORE_SUBSCRIPTION_SCOPE } from './billing/mobileIap.js';
import {
  ENROLLMENT_ALLOWANCE_SCOPE,
  ENROLLMENT_SHEET_BYTES_SCOPE,
  ENROLLMENT_SHEET_SCOPE,
  extractEnrollmentAllowanceForTombstone,
  seedEnrollmentAllowanceFromTombstone,
} from './enrollmentStore.js';
import { ACCOUNT_SUSPENSION_SCOPE, accountSuspensionSchema } from './reports.js';
import { EMAIL_CREDENTIAL_SCOPE, MEMBER_PROFILE_SCOPE, purgeMemberRecords } from './members.js';
import { PRESET_LIKE_SCOPE } from './presetMetrics.js';
import type { CloudStore } from './store.js';
import {
  ACCOUNT_TOMBSTONE_SCOPE,
  accountTombstoneSchema,
  applyTombstoneOnDailyFree,
  parseIdentityKey,
  readAccountTombstone,
  readTombstonesForAccount,
  tombstoneKey,
  type AccountTombstone,
} from './tombstone.js';
import { bucketSchema } from './walletSchema.js';

export {
  ACCOUNT_TOMBSTONE_SCOPE,
  accountTombstoneSchema,
  applyTombstoneOnDailyFree,
  readAccountTombstone,
  readTombstonesForAccount,
  tombstoneKey,
  type AccountTombstone,
};

export interface AccountIdentity {
  readonly issuer: string;
  readonly sub: string;
  readonly accountId: string;
}

export type RevokeIdentityHook = (identity: AccountIdentity) => Promise<void>;

export interface DeleteAccountOptions {
  readonly now?: (() => number) | undefined;
  readonly onRevokeIdentity?: RevokeIdentityHook | undefined;
  readonly onRevokeError?: ((error: unknown, identity: AccountIdentity) => void) | undefined;
}

export interface DeleteAccountResult {
  readonly deleted: true;
  readonly accountId: string;
  readonly tombstoneHash: string | null;
  readonly deletedCounts: Record<string, number>;
  readonly preservedPaymentRecords: number;
}

const regrantEntrySchema = z.discriminatedUnion('kind', [regrantDaySchema, regrantMonthSchema, regrantJobSchema]);
const idFieldSchema = z.object({ id: z.string() });
const grantIdSchema = z.object({ grantId: z.string() });
const accountFieldSchema = z.object({ accountId: z.string() });
const enrollmentRefSchema = z.object({ enrollmentId: z.string(), accountId: z.string() });

function tupleFirstMatch(id: string, matches: (first: string) => boolean): boolean {
  try {
    const parsed: unknown = JSON.parse(id);
    return Array.isArray(parsed) && typeof parsed[0] === 'string' && matches(parsed[0]);
  } catch {
    return false;
  }
}

function maxDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function mergePeriod(
  aDate: string | null,
  aCount: number,
  bDate: string | null,
  bCount: number,
): { readonly date: string | null; readonly count: number } {
  if (!aDate) return { date: bDate, count: bDate ? bCount : 0 };
  if (!bDate) return { date: aDate, count: aCount };
  if (aDate > bDate) return { date: aDate, count: aCount };
  if (bDate > aDate) return { date: bDate, count: bCount };
  return { date: aDate, count: Math.max(aCount, bCount) };
}

function dailyFreeDateOfBucket(idempotencyKey: string, grantedAt: number): string {
  const match = /(\d{4}-\d{2}-\d{2})$/.exec(idempotencyKey);
  return match?.[1] ?? kstDateKey(grantedAt);
}

function extractAccountDailyState(store: CloudStore, accountId: string) {
  let lastDailyFreeDate: string | null = null;
  for (const bucket of store.listWhere('bucket', 'accountId', [accountId], bucketSchema)) {
    if (bucket.source !== 'trial' || (bucket.reason !== 'daily-free' && bucket.reason !== 'daily')) continue;
    lastDailyFreeDate = maxDate(lastDailyFreeDate, dailyFreeDateOfBucket(bucket.idempotencyKey, bucket.grantedAt));
  }
  let day = { date: null as string | null, count: 0 };
  let month = { date: null as string | null, count: 0 };
  for (const entry of store.listWhere(DAILY_FREE_REGRANT_SCOPE, 'accountId', [accountId], regrantEntrySchema)) {
    if (entry.kind === 'day') day = mergePeriod(day.date, day.count, entry.kstDate, entry.count);
    else if (entry.kind === 'month') month = mergePeriod(month.date, month.count, entry.kstMonth, entry.count);
  }
  return { lastDailyFreeDate, day, month };
}

function upsertTombstones(
  store: CloudStore,
  accountId: string,
  identities: readonly AccountIdentity[],
  deletedAt: number,
): string | null {
  if (!identities.length) return null;
  const current = extractAccountDailyState(store, accountId);
  const enrollment = extractEnrollmentAllowanceForTombstone(store, accountId);
  const activeSuspension = store.get(ACCOUNT_SUSPENSION_SCOPE, accountId, accountSuspensionSchema);
  const receivedFirstConsent = store.get('grant-key', JSON.stringify([accountId, 'first-consent']), z.string()) !== undefined;
  let primaryHash: string | null = null;
  for (const { issuer, sub } of identities) {
    const hash = tombstoneKey(issuer, sub);
    primaryHash ??= hash;
    const prior = store.get(ACCOUNT_TOMBSTONE_SCOPE, hash, accountTombstoneSchema);
    const day = mergePeriod(prior?.dailyRegrantDate ?? null, prior?.dailyRegrantCount ?? 0, current.day.date, current.day.count);
    const month = mergePeriod(prior?.monthlyRegrantMonth ?? null, prior?.monthlyRegrantCount ?? 0, current.month.date, current.month.count);
    const enrollmentSheetsUsed = Math.max(prior?.enrollmentSheetsUsed ?? 0, prior?.enrollmentCount ?? 0, enrollment.enrollmentSheetsUsed);
    const enrollmentAttemptsUsed = Math.max(prior?.enrollmentAttemptsUsed ?? 0, enrollment.enrollmentAttemptsUsed);
    const suspended = Boolean(prior?.suspended) || Boolean(activeSuspension?.active);
    const suspensionReason = activeSuspension?.active ? activeSuspension.reason : (prior?.suspensionReason ?? null);
    const next: AccountTombstone = {
      hash,
      deletedAt,
      lastDailyFreeDate: maxDate(prior?.lastDailyFreeDate ?? null, current.lastDailyFreeDate),
      dailyRegrantDate: day.date,
      dailyRegrantCount: day.count,
      monthlyRegrantMonth: month.date,
      monthlyRegrantCount: month.count,
      enrollmentCount: enrollmentSheetsUsed,
      enrollmentSheetsUsed,
      enrollmentAttemptsUsed,
      firstConsentGranted: Boolean(prior?.firstConsentGranted) || receivedFirstConsent,
      suspended,
      suspensionReason,
    };
    store.put(ACCOUNT_TOMBSTONE_SCOPE, hash, next);
  }
  return primaryHash;
}

function purgeTupleIds(store: CloudStore, scope: string, matches: (first: string) => boolean): number {
  const ids = store.listIds(scope).filter(id => tupleFirstMatch(id, matches));
  return store.removeByIds(scope, ids);
}

function purgeTupleScope(store: CloudStore, scope: string, matches: (first: string, value: string) => boolean): number {
  const ids = store.listEntries(scope, z.unknown())
    .filter(e => tupleFirstMatch(e.id, first => matches(first, typeof e.value === 'string' ? e.value : '')))
    .map(e => e.id);
  return store.removeByIds(scope, ids);
}

function purgeMpwRecords(store: CloudStore, accountId: string, deletedCounts: Record<string, number>): void {
  const mpwJobIds = new Set(store.listWhereEntries('mpw-job', 'accountId', [accountId], idFieldSchema).map(e => e.id));
  const counts: Array<[string, number]> = [
    ['mpw-quote', store.removeWhere('mpw-quote', 'accountId', [accountId])],
    ['mpw-job', store.removeWhere('mpw-job', 'accountId', [accountId])],
    ['mpw-attempt', purgeTupleScope(store, 'mpw-attempt', (a, val) => a === accountId || mpwJobIds.has(val))],
    ['mpw-receipt', store.removeByIds('mpw-receipt', [...mpwJobIds])],
  ];
  for (const [scope, count] of counts) if (count > 0) deletedCounts[scope] = count;
}

function purgeAccountRecords(store: CloudStore, accountId: string, identityIds: readonly string[]) {
  const bucketIds = new Set(store.listWhereEntries('bucket', 'accountId', [accountId], grantIdSchema).map(e => e.id));
  const jobIds = new Set(store.listWhereEntries('job', 'accountId', [accountId], idFieldSchema).map(e => e.id));
  const memberPurge = purgeMemberRecords(store, accountId);
  const deletedCounts: Record<string, number> = {
    'enrollment-revision': store.removeByIds('enrollment-revision', [accountId]),
    'device-session': store.removeWhere('device-session', 'accountId', [accountId]),
    identity: store.removeByIds('identity', identityIds),
    consent: store.removeWhere('consent', 'accountId', [accountId]),
    bucket: store.removeWhere('bucket', 'accountId', [accountId]),
    'grant-key': purgeTupleScope(store, 'grant-key', (acct, grantId) => acct === accountId || bucketIds.has(grantId)),
    hold: store.removeWhere('hold', 'accountId', [accountId]),
    'wallet-entry': store.removeWhere('wallet-entry', 'accountId', [accountId]),
    quote: store.removeWhere('quote', 'accountId', [accountId]),
    job: store.removeWhere('job', 'accountId', [accountId]),
    'job-attempt': purgeTupleScope(store, 'job-attempt', (acct, jobId) => acct === accountId || jobIds.has(jobId)),
    result: store.removeByIds('result', [...jobIds]),
    'result-candidate': jobIds.size === 0 ? 0 : purgeTupleIds(store, 'result-candidate', jobId => jobIds.has(jobId)),
    'fal-result-evidence': store.removeByIds('fal-result-evidence', [...jobIds]),
    'segment-job': store.removeWhere('segment-job', 'accountId', [accountId]),
    'segment-limit': store.removeByIds('segment-limit', [accountId]),
    [DAILY_FREE_REGRANT_SCOPE]: store.removeWhere(DAILY_FREE_REGRANT_SCOPE, 'accountId', [accountId]),
    [ENROLLMENT_SHEET_SCOPE]: store.removeWhere(ENROLLMENT_SHEET_SCOPE, 'accountId', [accountId]),
    [ENROLLMENT_SHEET_BYTES_SCOPE]: store.removeWhere(ENROLLMENT_SHEET_BYTES_SCOPE, 'accountId', [accountId]),
    'enrollment-direct': store.removeWhere('enrollment-direct', 'accountId', [accountId]),
    [ENROLLMENT_ALLOWANCE_SCOPE]: store.removeWhere(ENROLLMENT_ALLOWANCE_SCOPE, 'accountId', [accountId]),
    [ACCOUNT_SUSPENSION_SCOPE]: store.removeByIds(ACCOUNT_SUSPENSION_SCOPE, [accountId]),
    [MEMBER_PROFILE_SCOPE]: memberPurge.memberProfile,
    [EMAIL_CREDENTIAL_SCOPE]: memberPurge.emailCredential,
    [PRESET_LIKE_SCOPE]: store.removeWhere(PRESET_LIKE_SCOPE, 'accountId', [accountId]),
  };
  purgeMpwRecords(store, accountId, deletedCounts);
  return { deletedCounts, jobIds };
}

function countPreservedPaymentRecords(store: CloudStore, accountId: string, deletedJobIds: ReadonlySet<string>): number {
  const enrollments = store.listWhereEntries('plan-enrollment', 'accountId', [accountId], enrollmentRefSchema);
  const enrollmentIds = new Set(enrollments.map(e => e.value.enrollmentId));
  const payments = store.listWhereEntries('plan-payment', 'accountId', [accountId], accountFieldSchema).length;
  const planAccount = store.get('plan-account', accountId, z.unknown()) !== undefined ? 1 : 0;
  const registrations = enrollmentIds.size
    ? store.listEntries('plan-registration', z.string()).filter(e => enrollmentIds.has(e.value)).length : 0;
  const billingEvidence = deletedJobIds.size
    ? store.listEntries('billing-evidence', z.unknown()).filter(e => tupleFirstMatch(e.id, jobId => deletedJobIds.has(jobId))).length : 0;
  const storePurchases = store.listWhereEntries(STORE_PURCHASE_SCOPE, 'accountId', [accountId], accountFieldSchema).length;
  const storeSubscriptions = store.get(STORE_SUBSCRIPTION_SCOPE, accountId, z.unknown()) !== undefined ? 1 : 0;
  return enrollments.length + payments + planAccount + registrations + billingEvidence + storePurchases + storeSubscriptions;
}

export function applyTombstoneOnAccountCreate(
  store: CloudStore,
  accountId: string,
  issuer: string,
  sub: string,
  nowMs = Date.now(),
): AccountTombstone | undefined {
  const tombstone = readAccountTombstone(store, issuer, sub);
  if (!tombstone) return undefined;
  if (tombstone.dailyRegrantDate !== null && tombstone.dailyRegrantCount > 0) {
    const dayId = `day:${accountId}:${tombstone.dailyRegrantDate}`;
    const existing = store.get(DAILY_FREE_REGRANT_SCOPE, dayId, regrantDaySchema);
    const count = Math.max(existing?.count ?? 0, tombstone.dailyRegrantCount);
    store.put(DAILY_FREE_REGRANT_SCOPE, dayId, { kind: 'day', accountId, kstDate: tombstone.dailyRegrantDate, count, updatedAt: nowMs });
  }
  if (tombstone.monthlyRegrantMonth !== null && tombstone.monthlyRegrantCount > 0) {
    const monthId = `month:${accountId}:${tombstone.monthlyRegrantMonth}`;
    const existing = store.get(DAILY_FREE_REGRANT_SCOPE, monthId, regrantMonthSchema);
    const count = Math.max(existing?.count ?? 0, tombstone.monthlyRegrantCount);
    store.put(DAILY_FREE_REGRANT_SCOPE, monthId, { kind: 'month', accountId, kstMonth: tombstone.monthlyRegrantMonth, count, updatedAt: nowMs });
  }
  seedEnrollmentAllowanceFromTombstone(store, accountId, tombstone, nowMs);
  if (tombstone.suspended) {
    store.put(ACCOUNT_SUSPENSION_SCOPE, accountId, {
      accountId,
      active: true,
      reason: tombstone.suspensionReason ?? 'prior-suspension',
      operatorId: 'system:tombstone',
      reportId: null,
      suspendedAt: nowMs,
      liftedAt: null,
      liftedBy: null,
    });
  }
  return tombstone;
}

export async function deleteAccount(
  store: CloudStore,
  rawAccountId: string,
  options: DeleteAccountOptions = {},
): Promise<DeleteAccountResult> {
  const accountId = z.string().min(1).parse(rawAccountId);
  const deletedAt = (options.now ?? Date.now)();
  const { identities, result } = store.transaction(() => {
    const identityIds = store.idsByValue('identity', accountId);
    const found: AccountIdentity[] = [];
    for (const id of identityIds) {
      const parsed = parseIdentityKey(id);
      if (parsed) found.push({ issuer: parsed.issuer, sub: parsed.sub, accountId });
    }
    const tombstoneHash = upsertTombstones(store, accountId, found, deletedAt);
    const { deletedCounts, jobIds } = purgeAccountRecords(store, accountId, identityIds);
    const preservedPaymentRecords = countPreservedPaymentRecords(store, accountId, jobIds);
    return {
      identities: found,
      result: { deleted: true as const, accountId, tombstoneHash, deletedCounts, preservedPaymentRecords },
    };
  });
  if (options.onRevokeIdentity) {
    for (const identity of identities) {
      try {
        await options.onRevokeIdentity(identity);
      } catch (error) {
        options.onRevokeError?.(error, identity);
      }
    }
  }
  return result;
}
