import { z } from 'zod';
import { cloudQuoteSchema } from './jobs.js';
import { balanceSchema, creditsSchema } from './wallet.js';

export const cloudMpwInputSchema = z.object({
  input: z.string().max(4000), version: z.string(), manifestSha256: z.string(),
  references: z.array(z.object({ dataUrl: z.string().max(7_000_000), role: z.string().min(1).max(160),
    name: z.string().max(160).optional(), notes: z.string().max(1000).optional() }).strict()).max(6),
}).strict();
export const cloudMpwRequestSchema = z.object({
  clientAttemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), quoteId: z.string(), input: cloudMpwInputSchema,
}).strict();
export const cloudMpwViewSchema = z.object({
  id: z.string(), clientAttemptId: z.string(),
  state: z.enum(['submitting', 'unknown', 'succeeded', 'failed']),
  settlement: z.enum(['held', 'committed', 'released']), chargedCredits: creditsSchema.nullable(),
  finalPrompt: z.string().nullable(), code: z.string().nullable(),
});
export const cloudMpwQuoteResponseSchema = z.object({ quote: cloudQuoteSchema, balance: balanceSchema });
export type CloudMpwInput = z.infer<typeof cloudMpwInputSchema>;
