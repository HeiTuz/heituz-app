import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CloudStore } from './store.js';

export const ACCOUNT_TOMBSTONE_SCOPE = 'account-tombstone';

export const accountTombstoneSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  deletedAt: z.number(),
  lastDailyFreeDate: z.string().nullable(),
  dailyRegrantDate: z.string().nullable(),
  dailyRegrantCount: z.number().int().nonnegative(),
  monthlyRegrantMonth: z.string().nullable(),
  monthlyRegrantCount: z.number().int().nonnegative(),
  enrollmentCount: z.number().int().nonnegative().default(0),
  enrollmentSheetsUsed: z.number().int().nonnegative().default(0),
  enrollmentAttemptsUsed: z.number().int().nonnegative().default(0),
  firstConsentGranted: z.boolean().default(false),
  suspended: z.boolean().default(false),
  suspensionReason: z.string().nullable().default(null),
});

export type AccountTombstone = z.infer<typeof accountTombstoneSchema>;

const identityTupleSchema = z.tuple([z.string(), z.string()]);

export function tombstoneKey(issuer: string, sub: string): string {
  return createHash('sha256').update(`${issuer}\0${sub}`).digest('hex');
}

export function parseIdentityKey(id: string): { readonly issuer: string; readonly sub: string } | undefined {
  try {
    const parsed = identityTupleSchema.safeParse(JSON.parse(id));
    return parsed.success ? { issuer: parsed.data[0], sub: parsed.data[1] } : undefined;
  } catch {
    return undefined;
  }
}

export function readAccountTombstone(store: CloudStore, issuer: string, sub: string): AccountTombstone | undefined {
  return store.get(ACCOUNT_TOMBSTONE_SCOPE, tombstoneKey(issuer, sub), accountTombstoneSchema);
}

export function readTombstonesForAccount(store: CloudStore, accountId: string): AccountTombstone[] {
  const tombstones: AccountTombstone[] = [];
  for (const id of store.idsByValue('identity', accountId)) {
    const parsed = parseIdentityKey(id);
    if (!parsed) continue;
    const tombstone = readAccountTombstone(store, parsed.issuer, parsed.sub);
    if (tombstone) tombstones.push(tombstone);
  }
  return tombstones;
}

export function applyTombstoneOnDailyFree(
  store: CloudStore,
  accountId: string,
  kstDate: string,
): { readonly blocked: boolean; readonly tombstone?: AccountTombstone } {
  const tombstone = readTombstonesForAccount(store, accountId).find(t => t.lastDailyFreeDate === kstDate);
  return tombstone ? { blocked: true, tombstone } : { blocked: false };
}
