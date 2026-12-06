import { z } from 'zod';
import { creditsSchema } from '../shared/cloud/wallet.js';
import {
  countAccountRefunds,
  DEFAULT_REPEAT_REFUND_THRESHOLD,
  hasDeviceUsedDailyFree,
  isDeviceAttestedInStore,
  markDeviceDailyFreeUsed,
} from './deviceAttestation.js';
import { CloudError } from './errors.js';
import type { CloudStore } from './store.js';
import { applyTombstoneOnDailyFree, readTombstonesForAccount } from './tombstone.js';
import type { CloudWallet } from './wallet.js';
import { bucketSchema, holdSchema, type Bucket } from './walletSchema.js';

export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DAILY_FREE_CREDITS = 10;
export const DEFAULT_DAILY_FREE_REGRANT_DAILY_LIMIT = 1;
export const DEFAULT_DAILY_FREE_REGRANT_MONTHLY_LIMIT = 3;

export const DAILY_FREE_GLOBAL_SCOPE = 'daily-free-global';
export const DAILY_FREE_REGRANT_SCOPE = 'daily-free-regrant';

const globalDailySchema = z.object({
  kstDate: z.string(),
  count: z.number().int().nonnegative(),
  updatedAt: z.number(),
});
export const regrantDaySchema = z.object({
  kind: z.literal('day'),
  accountId: z.string(),
  kstDate: z.string(),
  count: z.number().int().nonnegative(),
  updatedAt: z.number(),
});
export const regrantMonthSchema = z.object({
  kind: z.literal('month'),
  accountId: z.string(),
  kstMonth: z.string(),
  count: z.number().int().nonnegative(),
  updatedAt: z.number(),
});
export const regrantJobSchema = z.object({
  kind: z.literal('job'),
  accountId: z.string(),
  jobId: z.string(),
  kstDate: z.string(),
  kstMonth: z.string(),
  grantId: z.string(),
  amount: creditsSchema.positive(),
  at: z.number(),
});

export interface DailyFreeConfig {
  readonly dailyCredits?: number | undefined;
  readonly globalDailyLimit?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly deviceIdHash?: string | undefined;
  readonly requireDeviceAttestation?: boolean | undefined;
  readonly isSubscriber?: boolean | undefined;
  readonly repeatRefundThreshold?: number | undefined;
  readonly countAccountRefunds?: ((accountId: string) => number) | undefined;
  readonly isDeviceAttested?: ((deviceIdHash: string, nowMs: number, accountId?: string) => boolean) | undefined;
}
export interface DailyFreeRegrantOptions extends DailyFreeConfig {
  readonly amount?: number | undefined;
  readonly dailyLimit?: number | undefined;
  readonly monthlyLimit?: number | undefined;
}
export type DailyFreeDenyReason =
  | 'GLOBAL_DAILY_LIMIT'
  | 'ALREADY_GRANTED_TODAY'
  | 'DEVICE_ATTESTATION_REQUIRED'
  | 'DEVICE_DAILY_LIMIT'
  | 'REPEAT_REFUND_BLOCKED';
export type DailyFreeGrantResult =
  | { readonly granted: true; readonly replayed: boolean; readonly kstDate: string; readonly bucket: Bucket }
  | { readonly granted: false; readonly reason: DailyFreeDenyReason; readonly kstDate: string };
export type DailyFreeRegrantResult =
  | { readonly granted: true; readonly replayed: boolean; readonly kstDate: string; readonly kstMonth: string; readonly bucket: Bucket }
  | { readonly granted: false; readonly reason: 'DAILY_REGRANT_LIMIT' | 'MONTHLY_REGRANT_LIMIT' | 'NO_TRIAL_CHARGE'; readonly kstDate: string; readonly kstMonth: string };

export function kstDateKey(nowMs: number): string {
  if (!Number.isFinite(nowMs)) throw new CloudError('DAILY_FREE_CLOCK_INVALID');
  return new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function kstMonthKey(nowMs: number): string {
  return kstDateKey(nowMs).slice(0, 7);
}

export function nextKstMidnightMs(nowMs: number): number {
  if (!Number.isFinite(nowMs)) throw new CloudError('DAILY_FREE_CLOCK_INVALID');
  const shifted = nowMs + KST_OFFSET_MS;
  return (Math.floor(shifted / DAY_MS) + 1) * DAY_MS - KST_OFFSET_MS;
}

function parseLimit(value: number | undefined, fallback: number, allowInfinity: boolean): number {
  const limit = value ?? fallback;
  if (allowInfinity && limit === Infinity) return Infinity;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new CloudError('DAILY_FREE_CONFIG_INVALID');
  return limit;
}

function resolveRegrantAmount(store: CloudStore, accountId: string, jobId: string, options: DailyFreeRegrantOptions): number {
  if (options.amount !== undefined) return creditsSchema.parse(options.amount);
  const hold = store.get('hold', JSON.stringify([accountId, jobId]), holdSchema);
  if (!hold) return creditsSchema.positive().parse(options.dailyCredits ?? DEFAULT_DAILY_FREE_CREDITS);
  let trialCharged = 0;
  for (const alloc of hold.allocations) {
    if (!alloc.charged) continue;
    const bucket = store.get('bucket', alloc.grantId, bucketSchema);
    if (bucket?.source === 'trial') trialCharged += alloc.charged;
  }
  return options.dailyCredits !== undefined ? Math.min(trialCharged, options.dailyCredits) : trialCharged;
}

function tombstoneRegrantCounts(store: CloudStore, accountId: string, kstDate: string, kstMonth: string) {
  let dayCount = 0;
  let monthCount = 0;
  for (const t of readTombstonesForAccount(store, accountId)) {
    if (t.dailyRegrantDate === kstDate) dayCount = Math.max(dayCount, t.dailyRegrantCount);
    if (t.monthlyRegrantMonth === kstMonth) monthCount = Math.max(monthCount, t.monthlyRegrantCount);
  }
  return { dayCount, monthCount };
}

function checkDeviceEligibility(
  store: CloudStore,
  accountId: string,
  kstDate: string,
  nowMs: number,
  options: DailyFreeConfig,
): DailyFreeDenyReason | null {
  const deviceIdHash = options.deviceIdHash?.trim() || undefined;
  if (options.requireDeviceAttestation) {
    const attested = deviceIdHash
      ? (options.isDeviceAttested ?? ((id, t, acct) => isDeviceAttestedInStore(store, id, t, acct)))(deviceIdHash, nowMs, accountId)
      : false;
    if (!attested) return 'DEVICE_ATTESTATION_REQUIRED';
  }
  if (deviceIdHash && hasDeviceUsedDailyFree(store, deviceIdHash, kstDate, accountId)) {
    return 'DEVICE_DAILY_LIMIT';
  }
  return null;
}

export function grantDailyFree(
  store: CloudStore,
  wallet: CloudWallet,
  rawAccountId: string,
  options: DailyFreeConfig = {},
): DailyFreeGrantResult {
  const accountId = z.string().min(1).parse(rawAccountId);
  const dailyCredits = creditsSchema.positive().parse(options.dailyCredits ?? DEFAULT_DAILY_FREE_CREDITS);
  const globalLimit = parseLimit(options.globalDailyLimit, Infinity, true);
  const refundThreshold = options.repeatRefundThreshold ?? DEFAULT_REPEAT_REFUND_THRESHOLD;
  const nowMs = (options.now ?? Date.now)();
  const kstDate = kstDateKey(nowMs), expiresAt = nextKstMidnightMs(nowMs);
  const idempotencyKey = `daily-free:${accountId}:${kstDate}`;
  return store.transaction(() => {
    const existingId = store.get('grant-key', JSON.stringify([accountId, idempotencyKey]), z.string());
    if (existingId) {
      const bucket = store.get('bucket', existingId, bucketSchema);
      if (!bucket) throw new CloudError('CREDIT_BUCKET_NOT_FOUND', 500);
      return { granted: true, replayed: true, kstDate, bucket };
    }
    const refunds = (options.countAccountRefunds ?? (id => countAccountRefunds(store, id)))(accountId);
    if (refunds >= refundThreshold) return { granted: false, reason: 'REPEAT_REFUND_BLOCKED', kstDate };
    if (applyTombstoneOnDailyFree(store, accountId, kstDate).blocked) {
      return { granted: false, reason: 'ALREADY_GRANTED_TODAY', kstDate };
    }
    if (options.isSubscriber) {
      const bucket = wallet.grant({ accountId, source: 'trial', reason: 'daily-free', operatorId: null, amount: dailyCredits, expiresAt, idempotencyKey });
      return { granted: true, replayed: false, kstDate, bucket };
    }
    const deviceBlock = checkDeviceEligibility(store, accountId, kstDate, nowMs, options);
    if (deviceBlock) return { granted: false, reason: deviceBlock, kstDate };
    const global = store.get(DAILY_FREE_GLOBAL_SCOPE, kstDate, globalDailySchema) ?? { kstDate, count: 0, updatedAt: nowMs };
    if (global.count >= globalLimit) return { granted: false, reason: 'GLOBAL_DAILY_LIMIT', kstDate };
    const bucket = wallet.grant({ accountId, source: 'trial', reason: 'daily-free', operatorId: null, amount: dailyCredits, expiresAt, idempotencyKey });
    store.put(DAILY_FREE_GLOBAL_SCOPE, kstDate, { kstDate, count: global.count + 1, updatedAt: nowMs });
    if (options.deviceIdHash?.trim()) markDeviceDailyFreeUsed(store, options.deviceIdHash.trim(), kstDate, accountId, nowMs);
    return { granted: true, replayed: false, kstDate, bucket };
  });
}

export function regrantDailyFreeOnChargedFailure(
  store: CloudStore,
  wallet: CloudWallet,
  rawAccountId: string,
  rawJobId: string,
  options: DailyFreeRegrantOptions = {},
): DailyFreeRegrantResult {
  const accountId = z.string().min(1).parse(rawAccountId), jobId = z.string().min(1).parse(rawJobId);
  const dailyLimit = parseLimit(options.dailyLimit, DEFAULT_DAILY_FREE_REGRANT_DAILY_LIMIT, false);
  const monthlyLimit = parseLimit(options.monthlyLimit, DEFAULT_DAILY_FREE_REGRANT_MONTHLY_LIMIT, false);
  const nowMs = (options.now ?? Date.now)(), kstDate = kstDateKey(nowMs), kstMonth = kstMonthKey(nowMs);
  const expiresAt = nextKstMidnightMs(nowMs), jobRecordId = `job:${accountId}:${jobId}`;
  return store.transaction(() => {
    const existing = store.get(DAILY_FREE_REGRANT_SCOPE, jobRecordId, regrantJobSchema);
    if (existing) {
      const bucket = store.get('bucket', existing.grantId, bucketSchema);
      if (!bucket) throw new CloudError('CREDIT_BUCKET_NOT_FOUND', 500);
      return { granted: true, replayed: true, kstDate: existing.kstDate, kstMonth: existing.kstMonth, bucket };
    }
    const amount = resolveRegrantAmount(store, accountId, jobId, options);
    if (amount <= 0) return { granted: false, reason: 'NO_TRIAL_CHARGE', kstDate, kstMonth };
    const tombstone = tombstoneRegrantCounts(store, accountId, kstDate, kstMonth);
    const dayId = `day:${accountId}:${kstDate}`, monthId = `month:${accountId}:${kstMonth}`;
    const day = store.get(DAILY_FREE_REGRANT_SCOPE, dayId, regrantDaySchema) ?? { kind: 'day', accountId, kstDate, count: 0, updatedAt: nowMs };
    const dayCount = Math.max(day.count, tombstone.dayCount);
    if (dayCount >= dailyLimit) return { granted: false, reason: 'DAILY_REGRANT_LIMIT', kstDate, kstMonth };
    const month = store.get(DAILY_FREE_REGRANT_SCOPE, monthId, regrantMonthSchema) ?? { kind: 'month', accountId, kstMonth, count: 0, updatedAt: nowMs };
    const monthCount = Math.max(month.count, tombstone.monthCount);
    if (monthCount >= monthlyLimit) return { granted: false, reason: 'MONTHLY_REGRANT_LIMIT', kstDate, kstMonth };
    const bucket = wallet.grant({ accountId, source: 'trial', reason: 'daily-free-regrant', operatorId: null, amount, expiresAt, idempotencyKey: `daily-retry:${kstDate}:${jobId}` });
    store.put(DAILY_FREE_REGRANT_SCOPE, dayId, { ...day, count: dayCount + 1, updatedAt: nowMs });
    store.put(DAILY_FREE_REGRANT_SCOPE, monthId, { ...month, count: monthCount + 1, updatedAt: nowMs });
    store.insert(DAILY_FREE_REGRANT_SCOPE, jobRecordId, { kind: 'job', accountId, jobId, kstDate, kstMonth, grantId: bucket.grantId, amount, at: nowMs });
    return { granted: true, replayed: false, kstDate, kstMonth, bucket };
  });
}

export function createDailyFree(store: CloudStore, wallet: CloudWallet, defaults: DailyFreeConfig = {}) {
  return {
    grantDailyFree(accountId: string, options?: DailyFreeConfig) {
      return grantDailyFree(store, wallet, accountId, { ...defaults, ...options });
    },
    regrantDailyFreeOnChargedFailure(accountId: string, jobId: string, options?: DailyFreeRegrantOptions) {
      return regrantDailyFreeOnChargedFailure(store, wallet, accountId, jobId, { ...defaults, ...options });
    },
  };
}
export type CloudDailyFree = ReturnType<typeof createDailyFree>;
