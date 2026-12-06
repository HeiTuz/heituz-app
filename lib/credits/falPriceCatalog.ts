import { createHash } from 'node:crypto';
import { priceFromCost, type DevelopmentPolicy, type DevelopmentPolicyConfig } from './developmentPolicy.js';
import { FAL_SEEDREAM55_MODEL } from '../fal/models.js';
import { falSizeForModel, type FalTier } from '../fal/size.js';

/**
 * What fal charges us for one image, per model, tier and quality, in USD micros. A development table, not a quote: the credit
 * price a user pays comes from `developmentPrice` (policy: exchange rate, VAT, card fee, storage, margin), and the server quote of
 * P6 replaces this table. A cell that is not here is not zero - it is unknown, and a step that needs it has no estimate.
 *
 * The one row is Seedream 5.5, the model the lane still runs (through KIE; the retired fal models' rows are gone with them).
 */

export const FAL_PRICE_VERIFIED_DATE = '2026-10-12';

type Costs = Readonly<Record<string, number | null>>;

interface FalPriceRow {
  readonly modelId: string;
  readonly pricing: 'fixed' | 'token-provisional' | 'tentative';
  /** Micros by tier, then by quality (`any` for a fixed price). */
  readonly costs: Readonly<Partial<Record<FalTier, Costs>>>;
  /** Added per input image on the edit endpoint; null when it is not known. */
  readonly perInputImageMicros: number | null;
  readonly source: string;
  readonly checked?: string;
  readonly freeInputImages?: number;
}

export const FAL_PRICE_CATALOG: readonly FalPriceRow[] = Object.freeze([
  // Seedream 5.5: the model pages' own rates (read 2026-11-13), then compared with x-fal-billable-units on 2026-11-18 (unit $0.03): 1.5K 1328x1776 = 1.0 unit
  // and 2K 1760x2352 = 1.35 units on text-to-image, 1.5K with one reference = 1.4 units on edit (output 0.03 + input 0.012, no free image). Per output $0.03 up to
  // and including 2,610,000 pixels and $0.0405 above; the app's 1K (about 1.05 MP) and 2K (about 4.19 MP) sizes sit on either side of that line whatever the
  // ratio, so the tier alone names the rate. The fal dashboard totals of 2026-11-19 (no per-request figure there) add three 1K requests and fit the same rates:
  // 1K 1024x1024 = 1.0 unit, 1K with one reference plus 1K with two = 3.2 units, read as 1.4 + 1.8. Not measured: three or more references, references at 2K,
  // several outputs per request. Evidence: ~/results/imggen2-seedream55-price-20261118/.
  { modelId: FAL_SEEDREAM55_MODEL, pricing: 'fixed', perInputImageMicros: 12_000, checked: '2026-11-18',
    source: 'https://fal.ai/models/bytedance/seedream/v5.5/text-to-image',
    // 1.5K (1536x1536, about 2.36 MP) is under 2,610,000 pixels at every ratio, so it is in the 1K band.
    costs: { '1K': { any: 30_000 }, '1.5K': { any: 30_000 }, '2K': { any: 40_500 } } },
] satisfies FalPriceRow[]);

export interface FalPriceRequest {
  readonly modelId: string;
  readonly tier: FalTier;
  readonly quality: string;
  readonly inputImages: number;
  readonly promptChars?: number | undefined;
}

/** 실제 payload와 같은 크기 변환으로 견적 입력을 만든다. 엔진과 cloud가 공유한다. */
export function falPriceRequestFor(input: {
  readonly model: string; readonly size: string; readonly quality?: string | undefined;
  readonly inputImages?: number | undefined; readonly promptChars?: number | undefined;
}): FalPriceRequest {
  const size = falSizeForModel(input.model, input.size);
  if (!size) throw new Error('CREDIT_PRICING_UNAVAILABLE');
  return { modelId: input.model, tier: size.tier, quality: input.quality ?? 'medium', inputImages: input.inputImages ?? 0,
    promptChars: input.promptChars };
}

export interface FalCost {
  readonly row: { readonly kind: 'image' };
  readonly amountMicros: number;
  readonly billedDurationMs: null;
  /** `provisional`: the provider's own example for a token-priced image; the prompt's input tokens are not known to be in it. */
  readonly basis: 'exact' | 'provisional';
  readonly source: string;
}

/** The provider cost of one image, or a throw (`CREDIT_PRICING_UNAVAILABLE`) when this catalog does not know it. */
export function falCatalogCost(request: FalPriceRequest): FalCost {
  const row = FAL_PRICE_CATALOG.find((entry) => entry.modelId === request.modelId);
  const unavailable = () => Error('CREDIT_PRICING_UNAVAILABLE');
  if (!row) throw unavailable();
  if (!Number.isSafeInteger(request.inputImages) || request.inputImages < 0) throw unavailable();
  const costs = row.costs[request.tier];
  const base = costs?.[request.quality] ?? costs?.any;
  if (base === undefined || base === null) throw unavailable();
  if (request.inputImages > 0 && row.perInputImageMicros === null) throw unavailable();
  const chargedInputs = Math.max(0, request.inputImages - (row.freeInputImages ?? 0));
  return { row: { kind: 'image' }, amountMicros: base + chargedInputs * (row.perInputImageMicros ?? 0), billedDurationMs: null,
    basis: row.pricing === 'fixed' ? 'exact' : 'provisional', source: row.source };
}

/** 토큰 과금 모델은 원가의 1.5배를 예약하고 실청구로 정산한다. 서버 예약과 앱의 제출 전 상한이 같은 값을 쓴다. */
export const VARIABLE_RESERVE_BPS = 15_000;

/** 주어진 정책으로 이 요청에 예약할 크레딧이다. 가격을 모르는 칸은 `CREDIT_PRICING_UNAVAILABLE`을 던진다. */
export function falReservationCredits(policy: DevelopmentPolicy, input: {
  readonly model: string; readonly size: string; readonly quality?: string | undefined;
  readonly inputImages?: number | undefined; readonly promptChars?: number | undefined;
}): number {
  const cost = falCatalogCost(falPriceRequestFor(input));
  const reserved = cost.basis === 'provisional' ? { ...cost, amountMicros: Math.ceil(cost.amountMicros * VARIABLE_RESERVE_BPS / 10_000) } : cost;
  return priceFromCost(policy, reserved).chargeCredits;
}

/** Names this table together with the policy numbers a credit price is made from, so a changed table changes the version. */
export function falPriceVersion(config: DevelopmentPolicyConfig, modelId?: string): string {
  const catalog = FAL_PRICE_CATALOG.filter(row => modelId === undefined || row.modelId === modelId);
  return 'FAL-DEV-' + createHash('sha256').update(JSON.stringify({ config, catalog, checked: FAL_PRICE_VERIFIED_DATE })).digest('hex').slice(0, 20);
}
