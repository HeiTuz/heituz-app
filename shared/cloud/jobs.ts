import { z } from 'zod';
import { balanceSchema, creditsSchema } from './wallet.js';

export const cloudPresetIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

export const cloudImageInputSchema = z.object({
  kind: z.literal('image'), modelId: z.enum(['seedream-5-5']),
  prompt: z.string().trim().min(1).max(32_000),
  size: z.string().max(64), quality: z.enum(['low', 'medium', 'high']),
  format: z.enum(['png', 'jpeg', 'webp']),
  presetId: cloudPresetIdSchema.optional(),
  images: z.array(z.object({ b64: z.string().min(1).max(1_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict()).max(10),
}).strict();
export const cloudQuickAnimateInputSchema = z.object({
  kind: z.literal('video'),
  modelId: z.enum(['gemini-omni-flash-1-2', 'minimax-h3', 'grok-imagine-lite']),
  preset: z.literal('quick-animate'),
  durationSeconds: z.union([z.literal(4), z.literal(6)]),
  resolution: z.enum(['720p', '768p', '480p']),
  images: z.array(z.object({ b64: z.string().min(1).max(1_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict()).length(1),
}).strict().superRefine((val, ctx) => {
  const valid = (val.modelId === 'gemini-omni-flash-1-2' && val.durationSeconds === 4 && val.resolution === '720p')
    || (val.modelId === 'minimax-h3' && val.durationSeconds === 4 && val.resolution === '768p')
    || (val.modelId === 'grok-imagine-lite' && val.durationSeconds === 6 && (val.resolution === '720p' || val.resolution === '480p'));
  if (!valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Quick Animate model, duration, and resolution must match a supported product' });
  }
});
export const cloudJobInputSchema = z.discriminatedUnion('kind', [cloudImageInputSchema, cloudQuickAnimateInputSchema]);
export const cloudQuoteSchema = z.object({
  quoteId: z.string(), policyVersion: z.string(), inputDigest: z.string(),
  chargeCredits: creditsSchema, expiresAt: z.number(),
  basis: z.enum(['exact', 'upper-bound', 'provisional']),
  templateVersion: z.string().optional(),
  reason: z.enum(['enroll']).optional(),
});
export const cloudQuoteResponseSchema = z.object({
  quote: cloudQuoteSchema, balance: balanceSchema,
});
export const cloudJobRequestSchema = z.object({
  clientAttemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  quoteId: z.string(), input: cloudImageInputSchema,
  skipTrial: z.boolean().optional(),
}).strict();
/** 서버 입구용: 이미지와 Quick Animate 영상을 모두 받는다. CloudJobRequest(이미지 전용 클라이언트 타입)는 그대로 둔다. */
export const cloudAnyJobRequestSchema = cloudJobRequestSchema.extend({ input: cloudJobInputSchema }).strict();
export const cloudJobViewSchema = z.object({
  id: z.string(), clientAttemptId: z.string(),
  state: z.enum(['reserved', 'submitting', 'accepted', 'unknown', 'succeeded', 'failed', 'canceled']),
  settlement: z.enum(['held', 'committed', 'released']),
  chargeCredits: creditsSchema, chargedCredits: creditsSchema.nullable(),
  code: z.string().nullable(), resultReady: z.boolean(),
  sheetId: z.string().optional(),
});
export type CloudImageInput = z.infer<typeof cloudImageInputSchema>;
export type CloudQuickAnimateInput = z.infer<typeof cloudQuickAnimateInputSchema>;
export type CloudJobInput = z.infer<typeof cloudJobInputSchema>;
export type CloudQuote = z.infer<typeof cloudQuoteSchema>;
export type CloudJobRequest = z.infer<typeof cloudJobRequestSchema>;
export type CloudJobView = z.infer<typeof cloudJobViewSchema>;

/** quoteId와 expiresAt은 같은 금액의 재견적에서 planHash를 바꾸지 않는다. */
export function cloudQuoteIdentity(quote: CloudQuote) {
  return { policyVersion: quote.policyVersion, inputDigest: quote.inputDigest,
    chargeCredits: quote.chargeCredits, basis: quote.basis };
}
