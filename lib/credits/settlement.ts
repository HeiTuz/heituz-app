import type { CreditStore } from './store.js';
import type { CreditJob, ProviderEvidence } from './types.js';
export function creditJobView(job: CreditJob) {
  return { requestId: job.requestId, quoteId: job.quoteId, state: job.state,
    chargeCredits: job.chargeCredits, policyVersion: job.policyVersion ?? null, result: job.savedResult ?? null };
}
export function ownedCreditJob(store: CreditStore, accountId: string, requestId: string) {
  const job = store.job(requestId);
  if (!job || job.accountId !== accountId) throw Error('CREDIT_JOB_NOT_FOUND');
  return job;
}
function assertEvidence(job: CreditJob, evidence: ProviderEvidence) {
  const current = job.binding, next = evidence.binding;
  if (current.providerId !== next.providerId || current.providerModelId !== next.providerModelId
    || current.mappingVersion !== next.mappingVersion || (current.taskId && current.taskId !== next.taskId)) {
    throw Error('CREDIT_PROVIDER_BINDING_CONFLICT');
  }
  if (['accepted','success'].includes(evidence.state) && !next.taskId) throw Error('CREDIT_TASK_REQUIRED');
}
// Trusted provider evidence only; no public callback or caller-supplied key.
export function settleCreditJob(store: CreditStore, requestId: string, evidence: ProviderEvidence) {
  return store.transaction(() => {
    const job = store.job(requestId);
    if (!job) throw Error('CREDIT_JOB_NOT_FOUND');
    assertEvidence(job, evidence);
    const state = evidence.state === 'failed' && evidence.charge !== 'not-charged' ? 'unknown' : evidence.state;
    if (job.state === 'success' || job.state === 'failed') {
      if (state === 'accepted' || state === 'unknown') return creditJobView(job);
      if (state !== job.state) throw Error('CREDIT_TERMINAL_CONFLICT');
      return creditJobView(job);
    }
    if (job.state === 'reserved') throw Error('CREDIT_NOT_SUBMITTED');
    job.state = state;
    if (evidence.binding.taskId) job.binding.taskId = evidence.binding.taskId;
    if (state === 'success' || state === 'failed') {
      const wallet = store.wallet(job.accountId)!;
      wallet.held -= job.chargeCredits;
      if (state === 'success') wallet.spent += job.chargeCredits;
      else wallet.available += job.chargeCredits;
      store.putWallet(job.accountId, wallet);
      const kind = state === 'success' ? 'commit' : 'release';
      store.append({ entryId: `${requestId}:${kind}`, requestId, accountId: job.accountId,
        quoteId: job.quoteId, credits: job.chargeCredits, ...(job.policyVersion?{policyVersion:job.policyVersion}:{}), kind });
    }
    store.putJob(job);
    return creditJobView(job);
  });
}
