import { hashCanonical } from '../engine/hash.js';
import type { RunPlan, StepEstimate } from '../../shared/run/plan.js';
import { cloudQuoteIdentity, type CloudQuote } from '../../shared/cloud/jobs.js';
import { CloudClientError } from './client.js';

export function cloudStepEstimate(quote: CloudQuote): StepEstimate {
  return { unit: 'credits', amount: quote.chargeCredits, basis: quote.basis,
    source: `cloud:${quote.policyVersion}:${quote.inputDigest}` };
}
/** 로컬 계획의 해시와 cloud의 경제적 계약을 함께 승인한다. 세션/기한/quote ID는 해시에서 제외한다. */
export function bindCloudPlan(plan: Pick<RunPlan, 'planHash'>, quotes: Readonly<Record<string, CloudQuote>>, available: number) {
  const entries = Object.entries(quotes).sort(([a], [b]) => a.localeCompare(b));
  const total = entries.reduce((sum, [, quote]) => sum + quote.chargeCredits, 0);
  if (total > available) throw new CloudClientError('CREDIT_INSUFFICIENT_BALANCE', 409);
  return { planHash: hashCanonical({ localPlanHash: plan.planHash,
    quotes: entries.map(([stepId, quote]) => ({ stepId, ...cloudQuoteIdentity(quote) })) }), totalCredits: total, quotes };
}
export function requireCloudPlan(expected: string, current: ReturnType<typeof bindCloudPlan>) {
  if (expected !== current.planHash) throw new CloudClientError('PLAN_CHANGED', 409);
  return current;
}
