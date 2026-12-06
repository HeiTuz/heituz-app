import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { balanceSchema, creditsSchema } from '../shared/cloud/wallet.js';
import { bucketSchema, holdSchema, entrySchema, type Bucket, type Hold } from './walletSchema.js';
import type { CloudStore } from './store.js';
import { CloudError } from './errors.js';

const key = (account: string, id: string) => JSON.stringify([account, id]);
const grantInput = bucketSchema.pick({ accountId: true, source: true, reason: true, operatorId: true,
  amount: true, expiresAt: true, idempotencyKey: true }).extend({
  accountId: z.string().min(1), reason: z.string().min(1), idempotencyKey: z.string().min(1), amount: creditsSchema.positive(),
});
export interface ReserveInput {
  readonly accountId: string;
  readonly requestId: string;
  readonly amount: number;
  readonly skipTrial?: boolean | undefined;
}
function normalizeReserve(
  accountOrInput: string | ReserveInput,
  requestId?: string,
  amount?: number,
  options?: { readonly skipTrial?: boolean | undefined },
): { account: string; requestId: string; amount: number; skipTrial: boolean } {
  if (typeof accountOrInput === 'string') {
    return { account: accountOrInput, requestId: requestId ?? '', amount: amount ?? 0, skipTrial: options?.skipTrial === true };
  }
  return { account: accountOrInput.accountId, requestId: accountOrInput.requestId, amount: accountOrInput.amount, skipTrial: accountOrInput.skipTrial === true };
}
class Wallet {
  private readonly now: () => number;
  constructor(private readonly store: CloudStore, private readonly options: { compensationTtlMs: number; now?: () => number }) {
    if (!Number.isSafeInteger(options.compensationTtlMs) || options.compensationTtlMs <= 0) throw new CloudError('CREDIT_POLICY_REQUIRED');
    this.now = options.now ?? Date.now;
  }
  private buckets(account: string) { return this.store.listWhere('bucket', 'accountId', [account], bucketSchema); }
  private entry(bucket: Bucket, requestId: string, kind: z.infer<typeof entrySchema>['kind'], amount: number) {
    if (amount) this.store.insert('wallet-entry', randomUUID(), { accountId: bucket.accountId, grantId: bucket.grantId, requestId, kind, amount, at: this.now() });
  }
  grant(raw: z.input<typeof grantInput>) {
    const { store, now } = this;
    const input = grantInput.parse(raw);
    return store.transaction(() => {
      const previousId = store.get('grant-key', key(input.accountId, input.idempotencyKey), z.string());
      if (previousId) {
        const previous = store.get('bucket', previousId, bucketSchema);
        if (!previous || Object.entries(input).some(([k, v]) => Reflect.get(previous, k) !== v)) throw new CloudError('CREDIT_GRANT_CONFLICT');
        return previous;
      }
      if (input.expiresAt <= now()) throw new CloudError('CREDIT_GRANT_EXPIRED');
      const bucket: Bucket = { ...input, grantId: randomUUID(), grantedAt: now(), remaining: input.amount, held: 0, spent: 0, expired: 0, revoked: false };
      store.insert('bucket', bucket.grantId, bucket);
      store.insert('grant-key', key(input.accountId, input.idempotencyKey), bucket.grantId);
      this.entry(bucket, input.idempotencyKey, 'grant', input.amount);
      return bucket;
    });
  }
  expire(account: string) {
    const { store, now } = this;
    return store.transaction(() => {
      for (const bucket of this.buckets(account)) {
        if (bucket.expiresAt > now() || !bucket.remaining) continue;
        this.entry(bucket, 'expiry', 'expire', bucket.remaining);
        bucket.expired += bucket.remaining; bucket.remaining = 0;
        store.put('bucket', bucket.grantId, bucket); // held는 만료 배치에서 절대 건드리지 않는다.
      }
    });
  }
  balance(account: string) {
    const { store } = this;
    return store.transaction(() => {
      this.expire(account);
      const all = this.buckets(account);
      const sum = (field: 'remaining' | 'held' | 'spent' | 'expired' | 'amount') => all.reduce((n, b) => n + b[field], 0);
      const result = balanceSchema.parse({ available: sum('remaining'), held: sum('held'), spent: sum('spent'),
        expired: sum('expired'), granted: sum('amount'),
        nextExpiry: all.filter(b => b.remaining > 0).reduce<number | null>((a, b) => a === null ? b.expiresAt : Math.min(a, b.expiresAt), null) });
      if (result.granted !== result.available + result.held + result.spent + result.expired) throw new CloudError('CREDIT_LEDGER_INVARIANT', 500);
      return result;
    });
  }
  trialAvailable(account: string): number {
    return this.store.transaction(() => {
      this.expire(account);
      return this.buckets(account).filter(b => b.source === 'trial').reduce((n, b) => n + b.remaining, 0);
    });
  }
  reserve(account: string, requestId: string, amount: number, options?: { readonly skipTrial?: boolean | undefined }): Hold;
  reserve(input: ReserveInput): Hold;
  reserve(
    accountOrInput: string | ReserveInput,
    rawRequestId?: string,
    rawAmount?: number,
    options?: { readonly skipTrial?: boolean | undefined },
  ): Hold {
    const { store } = this;
    const { account, requestId, amount, skipTrial } = normalizeReserve(accountOrInput, rawRequestId, rawAmount, options);
    creditsSchema.positive().parse(amount);
    return store.transaction(() => {
      const previous = store.get('hold', key(account, requestId), holdSchema);
      if (previous) {
        if (previous.amount !== amount) throw new CloudError('CREDIT_RESERVE_CONFLICT');
        return previous;
      }
      this.balance(account);
      const candidates = this.buckets(account).filter(b => !skipTrial || b.source !== 'trial');
      if (candidates.reduce((n, b) => n + b.remaining, 0) < amount) throw new CloudError('CREDIT_INSUFFICIENT_BALANCE');
      let left = amount;
      const allocations: Hold['allocations'] = [];
      for (const bucket of candidates.sort((a, b) => a.expiresAt - b.expiresAt || a.grantId.localeCompare(b.grantId))) {
        const take = Math.min(left, bucket.remaining);
        if (!take) continue;
        bucket.remaining -= take; bucket.held += take; left -= take;
        store.put('bucket', bucket.grantId, bucket);
        this.entry(bucket, requestId, 'reserve', take);
        allocations.push({ grantId: bucket.grantId, amount: take, charged: 0 });
      }
      const hold: Hold = { accountId: account, requestId, amount, charged: 0, state: 'held', allocations };
      store.insert('hold', key(account, requestId), hold);
      return hold;
    });
  }
  private giveBack(bucket: Bucket, requestId: string, amount: number, phase = 'release') {
    const { now, options } = this;
    if (!amount) return;
    if (!bucket.revoked && bucket.expiresAt > now()) { bucket.remaining += amount; return; }
    bucket.expired += amount;
    this.entry(bucket, requestId, 'expire', amount);
    if (bucket.revoked || bucket.source === 'trial') return; // 회수분과 만료된 trial(하루 1장)은 보상 버킷을 만들지 않는다.
    this.grant({ accountId: bucket.accountId, source: 'compensation', reason: 'expired-reservation-return',
      operatorId: null, amount, expiresAt: now() + options.compensationTtlMs,
      idempotencyKey: `${phase}:${requestId}:${bucket.grantId}` });
  }
  settle(account: string, requestId: string, charged: number): Hold {
    const { store } = this;
    creditsSchema.parse(charged);
    return store.transaction(() => {
      const hold = store.get('hold', key(account, requestId), holdSchema);
      if (!hold) throw new CloudError('CREDIT_HOLD_NOT_FOUND', 404);
      if (hold.state !== 'held') {
        if (hold.charged !== charged) throw new CloudError('CREDIT_TERMINAL_CONFLICT');
        return hold;
      }
      if (charged > hold.amount) throw new CloudError('CREDIT_COST_EXCEEDS_RESERVATION');
      let left = charged;
      for (const allocation of hold.allocations) {
        const bucket = store.get('bucket', allocation.grantId, bucketSchema);
        if (!bucket) throw new CloudError('CREDIT_BUCKET_NOT_FOUND', 500);
        const used = Math.min(left, allocation.amount), returned = allocation.amount - used;
        bucket.held -= allocation.amount; bucket.spent += used; left -= used; allocation.charged = used;
        this.entry(bucket, requestId, 'commit', used); this.entry(bucket, requestId, 'release', returned);
        this.giveBack(bucket, requestId, returned); store.put('bucket', bucket.grantId, bucket);
      }
      hold.charged = charged; hold.state = charged ? 'committed' : 'released';
      store.put('hold', key(account, requestId), hold);
      return hold;
    });
  }
  grantBeta(accountId: string, amount: number, expiresAt: number, idempotencyKey: string, operatorId: string) {
    if (!operatorId.trim()) throw new CloudError('CREDIT_OPERATOR_REQUIRED', 403);
    return this.grant({ accountId, amount, expiresAt, idempotencyKey, operatorId, source: 'adjustment', reason: 'beta' });
  }
  refund(account: string, requestId: string) {
    return this.store.transaction(() => {
      const hold = this.hold(account, requestId);
      if (!hold) throw new CloudError('CREDIT_HOLD_NOT_FOUND', 404);
      if (hold.state === 'refunded' || hold.state === 'released') return hold;
      if (hold.state !== 'committed') throw new CloudError('CREDIT_NOT_COMMITTED');
      for (const allocation of hold.allocations) {
        const bucket = this.store.get('bucket', allocation.grantId, bucketSchema);
        if (!bucket) throw new CloudError('CREDIT_BUCKET_NOT_FOUND', 500);
        bucket.spent -= allocation.charged;
        this.entry(bucket, requestId, 'refund', allocation.charged);
        this.giveBack(bucket, requestId, allocation.charged, 'refund');
        this.store.put('bucket', bucket.grantId, bucket);
      }
      hold.charged = 0; hold.state = 'refunded';
      this.store.put('hold', key(account, requestId), hold);
      return hold;
    });
  }
  /**
   * 한 출처(source)의 사용 가능한 몫을 keep 이하로 줄인다. 이월 상한과 해지 만료에 쓴다.
   * 예약 몫은 건드리지 않고, 같은 인자로 다시 돌려도 결과가 같다.
   */
  forfeit(account: string, source: Bucket['source'], keep: number, requestId: string) {
    creditsSchema.parse(keep);
    return this.store.transaction(() => {
      this.expire(account);
      const live = this.buckets(account).filter(b => b.source === source && b.remaining > 0)
        .sort((a, b) => b.expiresAt - a.expiresAt || a.grantId.localeCompare(b.grantId));
      let excess = live.reduce((n, b) => n + b.remaining, 0) - keep, forfeited = 0;
      for (const bucket of live) {
        const take = Math.min(Math.max(excess, 0), bucket.remaining);
        if (!take) continue;
        bucket.remaining -= take; bucket.expired += take; excess -= take; forfeited += take;
        this.entry(bucket, `forfeit:${requestId}`, 'expire', take);
        this.store.put('bucket', bucket.grantId, bucket);
      }
      return forfeited;
    });
  }
  /**
   * 결제 환불로 지급분을 회수한다. 남은 몫은 만료로 돌리고 확정 사용분은 회수하지 않는다(법 검토 전 가정).
   * 예약 중인 몫은 반환 시점에 보상 지급 없이 만료로 넘어간다. 지급 자체가 없었으면 아무 일도 하지 않는다.
   */
  revoke(account: string, idempotencyKey: string, requestId: string) {
    return this.store.transaction(() => {
      const id = this.store.get('grant-key', key(account, idempotencyKey), z.string());
      const bucket = id ? this.store.get('bucket', id, bucketSchema) : undefined;
      if (!bucket) return { revoked: 0, unrecovered: 0 };
      const revoked = bucket.remaining;
      this.entry(bucket, `revoke:${requestId}`, 'expire', revoked);
      bucket.expired += revoked; bucket.remaining = 0; bucket.revoked = true;
      this.store.put('bucket', bucket.grantId, bucket);
      return { revoked, unrecovered: bucket.spent + bucket.held };
    });
  }
  /** 가장 먼저 만료되는 사용 가능한 몫과 그 합계. 없으면 null. */
  nextExpiring(account: string) {
    return this.store.transaction(() => {
      this.expire(account);
      const live = this.buckets(account).filter(b => b.remaining > 0);
      if (!live.length) return null;
      const at = Math.min(...live.map(b => b.expiresAt));
      return { at, amount: live.filter(b => b.expiresAt === at).reduce((n, b) => n + b.remaining, 0) };
    });
  }
  hold(account: string, requestId: string) { return this.store.get('hold', key(account, requestId), holdSchema); }
  ledger(account: string) { return this.store.listWhere('wallet-entry', 'accountId', [account], entrySchema); }
  /** 정산 대상(또는 확정 정산분)에 오늘의 1장(trial) 버킷 몫이 1크레딧 이상 포함되는지 판정한다. */
  settledWithTrial(account: string, requestId: string, projectedCharge?: number): boolean {
    const hold = this.hold(account, requestId);
    if (!hold || hold.state === 'released' || hold.state === 'refunded') return false;
    if (hold.state === 'committed') {
      return hold.allocations.some(alloc =>
        alloc.charged > 0 && this.store.get('bucket', alloc.grantId, bucketSchema)?.source === 'trial');
    }
    let left = projectedCharge ?? hold.amount;
    for (const alloc of hold.allocations) {
      const used = Math.min(left, alloc.amount);
      left -= used;
      if (used > 0 && this.store.get('bucket', alloc.grantId, bucketSchema)?.source === 'trial') return true;
    }
    return false;
  }
}
export function createWallet(store: CloudStore, options: { compensationTtlMs: number; now?: () => number }) {
  return new Wallet(store, options);
}
export type CloudWallet = ReturnType<typeof createWallet>;
