import { z } from 'zod';

export const creditsSchema = z.number().int().nonnegative().max(1_000_000_000);
export const balanceSchema = z.object({
  available: creditsSchema, held: creditsSchema, spent: creditsSchema,
  expired: creditsSchema, granted: creditsSchema, nextExpiry: z.number().nullable(),
  trialAvailable: creditsSchema.optional(),
  creditAccess: z.boolean().optional(),
  /** 이 계정이 현재 판 약관에 동의했는지. 동의를 요구하지 않는 서버와 옛 서버는 보내지 않으니 없으면 모름이다. */
  consentCurrent: z.boolean().optional(),
});
export type CloudBalance = z.infer<typeof balanceSchema>;
