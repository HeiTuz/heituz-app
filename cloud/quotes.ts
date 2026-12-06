import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ENROLLMENT_SHEET_MAX_B64_BYTES, type EnrollmentTemplateKind } from '../shared/cloud/enrollment.js';
import { cloudJobInputSchema, cloudQuoteSchema, type CloudImageInput, type CloudJobInput } from '../shared/cloud/jobs.js';
import { hashCanonical, sha256Text } from '../lib/engine/hash.js';
import { detectImageMimeFromB64 } from '../lib/refs.js';
import { FalError } from '../lib/fal/types.js';
import { developmentPrice } from '../lib/credits/developmentPolicy.js';
import { KIE_GEMINI_OMNI_ENDPOINT, KIE_MINIMAX_H3_ENDPOINT, KIE_QUICK_ANIMATE_ENDPOINT } from '../lib/cloud/kieTask.js';
import { buildFalRequest } from '../lib/fal/payload.js';
import { FAL_PRICE_CATALOG, falPriceVersion, falReservationCredits } from '../lib/credits/falPriceCatalog.js';
import { priceFromCost, type DevelopmentPolicy } from '../lib/credits/developmentPolicy.js';
import { falSizeForModel } from '../lib/fal/size.js';
import type { CloudEnrollmentService } from './enrollment.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';
import { CloudError } from './errors.js';

export const storedQuoteSchema = cloudQuoteSchema.extend({
  accountId: z.string(), usedBy: z.string().nullable(), kind: z.enum(['image', 'video']).optional(),
});
/** 서버가 고정한 Quick Animate 프롬프트. 클라이언트 입력은 프롬프트를 담지 않는다. */
export const QUICK_ANIMATE_PROMPT = '做成视频，写实，有氛围感，人物不要说话。 '
  + 'Bring this photo to life as photorealistic, true-to-life footage that looks filmed by hand on a phone, '
  + 'as if the moment simply kept going. The first frame matches the photo exactly. '
  + 'Camera (手持感): a very slight, organic handheld sway with small, gentle shifts in angle, always keeping the main subject '
  + 'in the same place and the same framing; no sudden zoom, no cuts, no scene change and no reveal of new areas outside the frame. '
  + 'Motion (慢、细腻、自然): every movement is slow, delicate and smoothly continuous with real-world physics and weight, '
  + 'creating a calm, relaxed, unhurried atmosphere. '
  + 'People (人物保持不变): every person stays exactly as shown, with the same face, identity, facial proportions, makeup, hairstyle, '
  + 'accessories, outfit and body shape in every frame. They move only subtly: calm breathing that gently lifts the chest and shoulders, '
  + 'a soft shift of gaze or a slight turn of the head, an occasional natural blink, hair and loose fabric stirring lightly. '
  + 'When there are several people, each moves on their own and they never merge or swap features. '
  + 'Expressions stay natural and at ease; lips stay relaxed and still, with no talking, singing or mouthing of words (不说话、不对口型). '
  + 'Hands stay natural with five well-formed fingers and keep holding whatever they already hold. '
  + 'Scene (氛围感): only elements already in the photo move, gently and believably, such as leaves, water, light reflections, '
  + 'curtains, candle flames or drifting steam; nothing new appears and nothing disappears, and any text or logo stays unchanged. '
  + 'Where there are no people, the scene alone carries the motion. '
  + 'Look (写实): keep the original background, lighting, exposure, colors, depth of field, grain and photographic texture, '
  + 'including natural skin texture, with no added smoothing, beautifying, filters or color grading. '
  + 'Avoid flicker, morphing, warping or distortion of faces and bodies, changes to facial features, exaggerated expressions, '
  + 'rapid blinking, extra or malformed fingers, and mechanical, robotic or looping-jerk movement. '
  + 'Sound (只保留环境音): only the quiet, natural ambient sound that fits the scene, such as room tone, soft wind or distant city noise, '
  + 'with no speech, voices, narration, singing or music.';
export const promptOf = (input: CloudJobInput) => input.kind === 'video' ? QUICK_ANIMATE_PROMPT : input.prompt;
export interface CloudPricing {
  readonly version: string;
  price(input: CloudJobInput): { chargeCredits: number; basis: 'exact' | 'upper-bound' | 'provisional' };
  actualCredits?(billableUnits: string): number | null;
}
/** 주입한 정책으로 고정가는 그대로, 토큰 가격은 원가의 1.5배를 예약하고 실청구로 정산한다. 미확정 가격은 거절한다. */
export function falCloudPricing(policy: DevelopmentPolicy): CloudPricing {
  return { version: `cloud-${falPriceVersion(policy.config)}`,
    price(input) {
      if (input.kind === 'video') {
        const cost = developmentPrice(policy, { modelId: input.modelId, resolution: input.resolution, outputDurationMs: input.durationSeconds * 1000 });
        return { chargeCredits: cost.chargeCredits, basis: 'exact' };
      }
      const size = falSizeForModel(input.modelId, input.size);
      if (!size) throw new CloudError('CREDIT_ESTIMATE_UNAVAILABLE', 422);
      const row = FAL_PRICE_CATALOG.find(entry => entry.modelId === input.modelId);
      if (row?.pricing === 'tentative') throw new CloudError('CREDIT_VARIABLE_PRICE_POLICY_REQUIRED', 422);
      const chargeCredits = falReservationCredits(policy, { model: input.modelId, size: input.size, quality: input.quality,
        inputImages: input.images.length, promptChars: input.prompt.length });
      return { chargeCredits, basis: row?.pricing === 'token-provisional' ? 'provisional' : 'exact' };
    },
    actualCredits(billableUnits) {
      const n = Number(billableUnits);
      if (!Number.isFinite(n) || n <= 0) return null;
      return priceFromCost(policy, { row: { kind: 'image' }, amountMicros: Math.round(n * 1_000_000), billedDurationMs: null }).chargeCredits;
    } };
}
export const DEFAULT_REFERENCE_MAX_B64_BYTES = 1_000_000;
export function referenceMaxB64BytesForEnrollment(kind?: EnrollmentTemplateKind): number {
  return kind === 'body_sheet' || kind === 'style_with_sheet'
    ? ENROLLMENT_SHEET_MAX_B64_BYTES
    : DEFAULT_REFERENCE_MAX_B64_BYTES;
}
export const inputDigest = (input: CloudJobInput) => hashCanonical(input);
/** 입력 종류별 제출 계획. 영상은 KIE 전용 고정 계약(Gemini Omni 1.2 Flash 4초 720p 또는 구버전 MiniMax H3 / Grok Lite)이라 fal 요청 빌더를 거치지 않는다. */
export async function buildJobPlan(input: CloudJobInput, referenceMaxB64Bytes = DEFAULT_REFERENCE_MAX_B64_BYTES) {
  if (input.kind === 'image') return imageRequest(input, referenceMaxB64Bytes);
  const b64 = input.images[0]!.b64, mime = detectImageMimeFromB64(b64);
  if (!mime) throw new FalError('CLOUD_INPUT_UNSUPPORTED', 'Quick Animate needs a PNG, JPEG or WebP photo', { outcome: 'failed' });
  if (input.modelId === 'gemini-omni-flash-1-2') {
    const payload: Record<string, unknown> = {
      prompt: QUICK_ANIMATE_PROMPT,
      first_frame_url: `data:${mime};base64,${b64}`,
      duration: input.durationSeconds,
      resolution: input.resolution,
      aspect_ratio: 'auto',
    };
    const endpointId = KIE_GEMINI_OMNI_ENDPOINT;
    const fingerprint = hashCanonical({ endpointId, payload: { ...payload, first_frame_url: `sha256:${sha256Text(b64)}` } });
    return { endpointId, payload, fingerprint, bodyBytes: Buffer.byteLength(JSON.stringify(payload)) };
  }
  if (input.modelId === 'minimax-h3') {
    const payload: Record<string, unknown> = {
      prompt: QUICK_ANIMATE_PROMPT,
      first_frame_url: `data:${mime};base64,${b64}`,
      duration: input.durationSeconds,
      resolution: '768P',
    };
    const endpointId = KIE_MINIMAX_H3_ENDPOINT;
    const fingerprint = hashCanonical({ endpointId, payload: { ...payload, first_frame_url: `sha256:${sha256Text(b64)}` } });
    return { endpointId, payload, fingerprint, bodyBytes: Buffer.byteLength(JSON.stringify(payload)) };
  }
  const payload: Record<string, unknown> = { prompt: QUICK_ANIMATE_PROMPT, image_urls: [`data:${mime};base64,${b64}`],
    duration: String(input.durationSeconds), mode: 'normal', resolution: input.resolution };
  const endpointId = KIE_QUICK_ANIMATE_ENDPOINT;
  const fingerprint = hashCanonical({ endpointId, payload: { ...payload, image_urls: [`sha256:${sha256Text(b64)}`] } });
  return { endpointId, payload, fingerprint, bodyBytes: Buffer.byteLength(JSON.stringify(payload)) };
}
export function imageRequest(input: CloudImageInput, referenceMaxB64Bytes = DEFAULT_REFERENCE_MAX_B64_BYTES) {
  return buildFalRequest({ model: input.modelId, prompt: input.prompt, size: input.size, quality: input.quality,
    format: input.format, images: input.images, referenceMaxB64Bytes, maxBodyBytes: 11_000_000 });
}
export interface QuoteConsumeOverride {
  readonly digest: string;
  readonly isSheet: boolean;
  readonly templateVersion?: string | undefined;
}
interface ResolvedQuoteInput {
  readonly input: CloudJobInput;
  readonly digest: string;
  readonly isSheet: boolean;
  readonly referenceMaxB64Bytes: number;
  readonly templateVersion?: string | undefined;
}
export class CloudQuotes {
  constructor(private readonly store: CloudStore, private readonly wallet: CloudWallet,
    private readonly pricing: CloudPricing, private readonly now: () => number, private readonly ttlMs: number,
    private readonly enrollment?: CloudEnrollmentService) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new CloudError('CREDIT_QUOTE_TTL_REQUIRED');
  }
  private async resolveInput(accountId: string, raw: unknown): Promise<ResolvedQuoteInput> {
    if (raw && typeof raw === 'object' && 'template' in raw) {
      if (!this.enrollment) throw new CloudError('CLOUD_TEMPLATE_UNSUPPORTED', 400);
      const resolved = await this.enrollment.resolveTemplatedInput(accountId, raw);
      return {
        input: resolved.concreteInput,
        digest: resolved.digest,
        isSheet: resolved.isSheet,
        referenceMaxB64Bytes: referenceMaxB64BytesForEnrollment(resolved.kind),
        templateVersion: resolved.templateVersion,
      };
    }
    const input = cloudJobInputSchema.parse(raw);
    return { input, digest: inputDigest(input), isSheet: false, referenceMaxB64Bytes: DEFAULT_REFERENCE_MAX_B64_BYTES };
  }
  private computePrice(accountId: string, input: CloudJobInput, isSheet: boolean) {
    if (isSheet && this.enrollment) {
      const allowance = this.enrollment.getAllowance(accountId);
      if (allowance.remainingSheets > 0 && allowance.remainingAttempts > 0) {
        return { chargeCredits: 0, basis: 'exact' as const, reason: 'enroll' as const };
      }
    }
    return this.pricing.price(input);
  }
  async issue(accountId: string, raw: unknown) {
    const resolved = await this.resolveInput(accountId, raw);
    await buildJobPlan(resolved.input, resolved.referenceMaxB64Bytes); // 불가능한 입력은 예약/제출 이전에 거절한다.
    const price = this.computePrice(accountId, resolved.input, resolved.isSheet);
    const quote = storedQuoteSchema.parse({ quoteId: randomUUID(), accountId, usedBy: null,
      policyVersion: this.pricing.version, inputDigest: resolved.digest, chargeCredits: price.chargeCredits, basis: price.basis, kind: resolved.input.kind,
      ...(resolved.templateVersion ? { templateVersion: resolved.templateVersion } : {}),
      ...('reason' in price && price.reason ? { reason: price.reason } : {}),
      expiresAt: this.now() + this.ttlMs });
    this.store.insert('quote', quote.quoteId, quote);
    return { quote: cloudQuoteSchema.parse(quote), balance: { ...this.wallet.balance(accountId), trialAvailable: this.wallet.trialAvailable(accountId) } };
  }
  finalCharge(quoteId: string, reserved: number, billableUnits: string | null): number {
    if (reserved === 0) return 0;
    const quote = this.store.get('quote', quoteId, storedQuoteSchema);
    if (!quote || quote.basis !== 'provisional' || !this.pricing.actualCredits || billableUnits === null) return reserved;
    const actual = this.pricing.actualCredits(billableUnits);
    return actual === null ? reserved : Math.min(reserved, actual);
  }
  consume(account: string, id: string, input: CloudJobInput, jobId: string, override?: QuoteConsumeOverride) {
    const digest = override?.digest ?? inputDigest(input);
    const quote = this.store.get('quote', id, storedQuoteSchema);
    if (!quote || quote.accountId !== account || quote.inputDigest !== digest
      || (quote.kind !== undefined && quote.kind !== input.kind)) throw new CloudError('CREDIT_QUOTE_INVALID');
    if (quote.usedBy && quote.usedBy !== jobId) throw new CloudError('CREDIT_QUOTE_USED');
    if (quote.expiresAt <= this.now()) {
      const price = this.computePrice(account, input, override?.isSheet ?? false);
      if (quote.policyVersion !== this.pricing.version || price.chargeCredits !== quote.chargeCredits
        || price.basis !== quote.basis || quote.templateVersion !== override?.templateVersion) {
        throw new CloudError('CREDIT_QUOTE_CHANGED');
      }
      // 처리 전 검증: 같은 경제적 계약만 새 quoteId로 갱신하며 공급자 POST는 아직 없다.
      quote.usedBy = jobId;
      this.store.put('quote', id, quote);
      const refreshed = { ...quote, quoteId: randomUUID(), expiresAt: this.now() + this.ttlMs };
      this.store.insert('quote', refreshed.quoteId, refreshed);
      return refreshed;
    }
    quote.usedBy = jobId;
    this.store.put('quote', id, quote);
    return quote;
  }
}
