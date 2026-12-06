export interface CreditInput {
  modelId: string; prompt: string;
  options: { aspectRatio: string; resolution: string; background?: string };
}
export interface FixturePricing {
  fixtureOnly: true; version: string; rates: Record<string, Record<string, number>>;
  resolve?: (input: CreditInput) => {chargeCredits:number;mapping:InternalMapping;snapshot:unknown};
}
export interface ProviderBinding {
  providerId: string; providerModelId: string; mappingVersion: string; taskId?: string;
}
export interface InternalMapping extends ProviderBinding {
  providerCost: { currency: 'USD'; amountMicros: number };
}
export interface CreditQuote {
  quoteId: string; policyVersion: string; inputDigest: string; chargeCredits: number; expiresAt: number;
}
export interface StoredQuote extends CreditQuote {
  accountId: string; input: CreditInput; mapping: InternalMapping; usedRequestId?: string; pricingSnapshot?: unknown;
}
export interface Wallet { available: number; held: number; spent: number }
export type JobState = 'reserved' | 'submitting' | 'accepted' | 'unknown' | 'success' | 'failed';
export interface CreditJob {
  requestId: string; accountId: string; quoteId: string; idempotencyKey: string;
  inputDigest: string; input: CreditInput; chargeCredits: number; state: JobState;
  binding: InternalMapping; savedResult?: StoredResult; policyVersion?: string; pricingSnapshot?: unknown;
}
export interface StoredResult { resultId: string; storageKey: string; contentHash: string }
export interface ProviderEvidence {
  binding: ProviderBinding; state: 'accepted' | 'unknown' | 'success' | 'failed';
  charge: 'charged' | 'not-charged' | 'unknown';
}
export interface MockCreditProvider {
  mockOnly: true;
  submit(job: CreditJob): Promise<ProviderEvidence>;
  inspect(job: CreditJob): Promise<ProviderEvidence>;
}
export interface LedgerEntry {
  entryId: string; requestId: string; quoteId: string; accountId: string;
  kind: 'reserve' | 'commit' | 'release'; credits: number; policyVersion?: string;
}
