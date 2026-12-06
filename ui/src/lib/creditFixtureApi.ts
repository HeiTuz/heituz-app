import type { CreditInput, CreditQuote, Wallet } from '../../../lib/credits/types';
export interface FixtureJob { requestId: string; quoteId: string; state: string; chargeCredits: number; policyVersion?:string|null;
  result: { storageKey: string; resultId: string; contentHash: string } | null }
export interface FixtureStatus { fixtureOnly: true; pricingConfigured: boolean; wallet: Wallet; models: {id:string;label:string}[]; resolutions?:string[];pricingLabel?:string;policyVersion?:string }
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/credit-fixture/' + path, { credentials: 'same-origin',
    ...(body !== undefined ? { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw Error(data.error?.code ?? 'CREDIT_FIXTURE_ERROR');
  return data as T;
}
export const creditFixtureApi = {
  session: () => request<{fixtureOnly:true}>('session', {}), status: () => request<FixtureStatus>('status'),
  quote: (input: CreditInput) => request<CreditQuote>('quote', {input}),
  submit: (input: CreditInput, quoteId: string, idempotencyKey: string, outcome: string) => request<FixtureJob>('jobs', {input,quoteId,idempotencyKey,outcome}),
  jobs: () => request<{jobs:FixtureJob[]}>('jobs'),
  job: (id: string) => request<FixtureJob>('jobs/' + encodeURIComponent(id)),
};
export type CreditFixtureApi = typeof creditFixtureApi;
