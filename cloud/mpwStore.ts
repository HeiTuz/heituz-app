import { z } from 'zod';
import { cloudMpwViewSchema } from '../shared/cloud/mpw.js';
import { cloudQuoteSchema } from '../shared/cloud/jobs.js';
import type { CloudStore } from './store.js';
import { CloudError } from './errors.js';
import { mpwPriceSchema } from './mpwPolicy.js';

export const mpwQuoteSchema = cloudQuoteSchema.extend({ accountId: z.string(), usedBy: z.string().nullable() });
export const mpwJobSchema = cloudMpwViewSchema.extend({ accountId: z.string(), inputDigest: z.string(),
  chargeCredits: z.number(), inputTokenLimit: z.number(), outputTokenLimit: z.number(),
  pricePolicy: mpwPriceSchema, normalizedInputDigest: z.string() });
export const textReceiptSchema = z.object({ content: z.string(), inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative() });
export type MpwJob = z.infer<typeof mpwJobSchema>;
export type TextReceipt = z.infer<typeof textReceiptSchema>;
export function ownedMpw(store: CloudStore, account: string, id: string) {
  const job = store.get('mpw-job', id, mpwJobSchema);
  if (!job || job.accountId !== account) throw new CloudError('MPW_JOB_NOT_FOUND', 404);
  return job;
}
