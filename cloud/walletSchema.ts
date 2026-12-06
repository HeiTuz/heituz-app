import { z } from 'zod';
import { creditsSchema } from '../shared/cloud/wallet.js';

export const bucketSchema = z.object({
  grantId: z.string(), accountId: z.string(),
  source: z.enum(['plan_cycle', 'addon', 'trial', 'adjustment', 'compensation']),
  reason: z.string(), operatorId: z.string().nullable(),
  amount: creditsSchema, remaining: creditsSchema, held: creditsSchema, spent: creditsSchema, expired: creditsSchema,
  grantedAt: z.number(), expiresAt: z.number(), idempotencyKey: z.string(),
  /** 환불로 회수된 지급분. 예약 중이던 몫은 반환될 때 보상 지급 없이 만료로 넘어간다. */
  revoked: z.boolean().default(false),
});
export const holdSchema = z.object({
  accountId: z.string(), requestId: z.string(), amount: creditsSchema, charged: creditsSchema,
  state: z.enum(['held', 'committed', 'released', 'refunded']),
  allocations: z.array(z.object({ grantId: z.string(), amount: creditsSchema, charged: creditsSchema })),
});
export const entrySchema = z.object({
  accountId: z.string(), requestId: z.string(), grantId: z.string(),
  kind: z.enum(['grant', 'reserve', 'commit', 'release', 'expire', 'refund']),
  amount: creditsSchema, at: z.number(),
});
export type Bucket = z.infer<typeof bucketSchema>;
export type Hold = z.infer<typeof holdSchema>;
