import { z } from 'zod';
import { clientPlatformSchema } from './auth.js';
import { ACCEPTED_CONSENT_VERSIONS, BETA_CONSENT_VERSION } from './consentVersion.js';

export { BETA_CONSENT_VERSION };
export const consentRequestSchema = z.object({
  version: z.enum(ACCEPTED_CONSENT_VERSIONS),
  ageConfirmed: z.boolean().optional(),
  platform: clientPlatformSchema.optional(),
}).strict();
export const consentRecordSchema = z.object({
  accountId: z.string(),
  version: z.string(),
  acceptedAt: z.number(),
  ageConfirmed: z.boolean().optional(),
  platform: clientPlatformSchema.optional(),
}).strict();
export type ConsentRecord = z.infer<typeof consentRecordSchema>;
