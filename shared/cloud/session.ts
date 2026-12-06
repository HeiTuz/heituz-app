import { z } from 'zod';

/** 토큰은 로컬 HTTP 응답에 포함하지 않는다. */
export const cloudSessionAnswerSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable') }).strict(),
  z.object({ state: z.literal('signedOut') }).strict(),
  z.object({ state: z.literal('ready'), accountId: z.string(), expiresAt: z.number() }).strict(),
  z.object({ state: z.literal('error'), code: z.string() }).strict(),
]);
export type CloudSessionAnswer = z.infer<typeof cloudSessionAnswerSchema>;

export const cloudBridgeRequestSchema = z.object({
  channel: z.literal('imggen2.cloud'), id: z.string(),
  operation: z.enum(['read', 'write', 'delete', 'open']),
  origin: z.string().url(), value: z.string().optional(),
}).strict();
export const cloudBridgeResponseSchema = z.object({
  channel: z.literal('imggen2.cloud.reply'), id: z.string(),
  value: z.string().nullable().optional(), code: z.string().optional(),
}).strict();
