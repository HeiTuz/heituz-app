import { createHash, randomUUID } from 'node:crypto';
import type { CreditStore } from './store.js';
import type { CreditInput, CreditJob, FixturePricing, InternalMapping, MockCreditProvider, StoredQuote, StoredResult } from './types.js';
import { creditJobView, ownedCreditJob, settleCreditJob } from './settlement.js';
function digest(input: CreditInput) {
  if (!input.modelId || !input.prompt.trim() || !input.options?.aspectRatio || !input.options.resolution) throw Error('CREDIT_INPUT_INVALID');
  return createHash('sha256').update(JSON.stringify([input.modelId, input.prompt, optionKey(input)])).digest('hex');
}
function optionKey(input: CreditInput) {
  return JSON.stringify([input.options.aspectRatio, input.options.resolution, input.options.background ?? null]);
}
function quoteView(quote: StoredQuote) {
  const { quoteId, policyVersion, inputDigest, chargeCredits, expiresAt } = quote;
  return { quoteId, policyVersion, inputDigest, chargeCredits, expiresAt };
}
interface CreditServiceOptions {
  store: CreditStore; pricing: FixturePricing; mappings: Record<string, InternalMapping>;
  providers: Record<string, MockCreditProvider>; now?: () => number; quoteTtlMs?: number;
}
function quote(options: CreditServiceOptions, accountId: string, input: CreditInput) {
  const { store, pricing, mappings } = options, now = options.now ?? Date.now;
  if (!accountId) throw Error('CREDIT_IDENTITY_REQUIRED');
  const inputDigest = digest(input), resolved = pricing.resolve?.(input);
  const credits = resolved?.chargeCredits ?? pricing.rates[input.modelId]?.[optionKey(input)], mapping = resolved?.mapping ?? mappings[input.modelId];
  if (!Number.isSafeInteger(credits) || !credits || credits < 0 || !mapping) throw Error('CREDIT_PRICING_UNAVAILABLE');
  const row: StoredQuote = { quoteId: randomUUID(), accountId, policyVersion: pricing.version,
    inputDigest, chargeCredits: credits, expiresAt: now() + (options.quoteTtlMs ?? 60_000),
    input: { modelId: input.modelId, prompt: input.prompt, options: { aspectRatio: input.options.aspectRatio,
      resolution: input.options.resolution, ...(input.options.background !== undefined ? { background: input.options.background } : {}) } },
    mapping: structuredClone(mapping), ...(resolved ? {pricingSnapshot:structuredClone(resolved.snapshot)} : {}) };
  delete row.mapping.taskId;
  store.transaction(() => store.putQuote(row)); return quoteView(row);
}
function reserve(options: CreditServiceOptions, accountId: string, quoteId: string, idempotencyKey: string, input: CreditInput) {
  const { store } = options, now = options.now ?? Date.now;
  if (!accountId || !idempotencyKey) throw Error('CREDIT_IDENTITY_REQUIRED');
  const inputDigest = digest(input);
  return store.transaction(() => {
    const previous = store.request(accountId, idempotencyKey);
    if (previous) {
      const job = ownedCreditJob(store, accountId, previous);
      if (job.inputDigest !== inputDigest || job.quoteId !== quoteId) throw Error('CREDIT_IDEMPOTENCY_CONFLICT');
      return creditJobView(job);
    }
    const q = store.quote(quoteId);
    if (!q || q.accountId !== accountId || q.inputDigest !== inputDigest) throw Error('CREDIT_QUOTE_INVALID');
    if (q.usedRequestId) throw Error('CREDIT_QUOTE_USED');
    if (q.expiresAt <= now()) throw Error('CREDIT_QUOTE_EXPIRED');
    const wallet = store.wallet(accountId);
    if (!wallet || wallet.available < q.chargeCredits) throw Error('CREDIT_INSUFFICIENT_BALANCE');
    const job: CreditJob = { requestId: randomUUID(), accountId, quoteId, idempotencyKey, inputDigest,
      input: structuredClone(q.input), chargeCredits: q.chargeCredits, state: 'reserved', binding: structuredClone(q.mapping),
      policyVersion:q.policyVersion,...(q.pricingSnapshot!==undefined?{pricingSnapshot:structuredClone(q.pricingSnapshot)}:{}) };
    wallet.available -= q.chargeCredits; wallet.held += q.chargeCredits; q.usedRequestId = job.requestId;
    store.putWallet(accountId, wallet); store.putQuote(q); store.putJob(job); store.bindRequest(job);
    store.append({ entryId: `${job.requestId}:reserve`, requestId: job.requestId, quoteId, accountId,
      kind: 'reserve', credits: job.chargeCredits, ...(job.policyVersion?{policyVersion:job.policyVersion}:{}) }); return creditJobView(job);
  });
}
async function execute(options: CreditServiceOptions, accountId: string, requestId: string) {
  const { store, providers } = options;
  const job = store.transaction(() => {
    const row = ownedCreditJob(store, accountId, requestId);
    if (row.state !== 'reserved') return null;
    if (providers[row.binding.providerId]?.mockOnly !== true) throw Error('CREDIT_PROVIDER_UNAVAILABLE');
    row.state = 'submitting'; store.putJob(row); return row;
  });
  if (!job) return creditJobView(ownedCreditJob(store, accountId, requestId));
  let evidence;
  try { evidence = await providers[job.binding.providerId]!.submit(structuredClone(job)); }
  catch { evidence = { binding: job.binding, state: 'unknown' as const, charge: 'unknown' as const }; }
  return settleCreditJob(store, requestId, evidence);
}
async function reconcile(options: CreditServiceOptions, accountId: string, requestId: string) {
  const { store, providers } = options;
  const job = ownedCreditJob(store, accountId, requestId);
  if (['reserved','success','failed'].includes(job.state)) return creditJobView(job);
  const provider = providers[job.binding.providerId];
  if (provider?.mockOnly !== true) throw Error('CREDIT_PROVIDER_UNAVAILABLE');
  return settleCreditJob(store, requestId, await provider.inspect(structuredClone(job)));
}
function saveResult(store: CreditStore, accountId: string, requestId: string, result: StoredResult) {
  const saved = { resultId: result.resultId, storageKey: result.storageKey, contentHash: result.contentHash };
  if (Object.values(saved).some(value => typeof value !== 'string' || !value)) throw Error('CREDIT_RESULT_INVALID');
  return store.transaction(() => {
    const job = ownedCreditJob(store, accountId, requestId);
    if (job.state !== 'success') throw Error('CREDIT_RESULT_NOT_READY');
    if (job.savedResult && JSON.stringify(job.savedResult) !== JSON.stringify(saved)) throw Error('CREDIT_RESULT_CONFLICT');
    job.savedResult = saved; store.putJob(job); return creditJobView(job);
  });
}
export function createMockCreditService(options: CreditServiceOptions) {
  const { store, pricing, providers } = options;
  if (pricing.fixtureOnly !== true || Object.values(providers).some(p => p.mockOnly !== true)) throw Error('CREDIT_MOCK_ONLY');
  return {
    quote: (accountId: string, input: CreditInput) => quote(options, accountId, input),
    reserve: (accountId: string, quoteId: string, key: string, input: CreditInput) => reserve(options, accountId, quoteId, key, input),
    execute: (accountId: string, requestId: string) => execute(options, accountId, requestId),
    reconcile: (accountId: string, requestId: string) => reconcile(options, accountId, requestId),
    saveResult: (accountId: string, requestId: string, result: StoredResult) => saveResult(store, accountId, requestId, result),
    status: (accountId: string, requestId: string) => creditJobView(ownedCreditJob(store, accountId, requestId)),
    // Internal provider callback only. Authenticated transport is a release follow-up.
    applyProviderEvidence: (requestId: string, evidence: Parameters<typeof settleCreditJob>[2]) => settleCreditJob(store, requestId, evidence),
  };
}
