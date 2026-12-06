import { z } from 'zod';
import { enrollmentTemplateKindSchema } from '../shared/cloud/enrollment.js';
import { cloudJobViewSchema, cloudPresetIdSchema } from '../shared/cloud/jobs.js';
import type { CloudStore } from './store.js';
import { CloudError } from './errors.js';

const refSchema = z.object({ endpointId: z.string(), requestId: z.string(),
  statusUrl: z.string(), responseUrl: z.string(), cancelUrl: z.string() });
const moderationStageSchema = z.object({
  outcome: z.enum(['allow', 'reject', 'error']),
  scene: z.string(),
  checkedAt: z.number(),
  minorRisk: z.boolean(),
  categories: z.array(z.string()).optional(),
  imageHashes: z.array(z.string()),
  reason: z.string().optional(),
});
export const jobModerationSchema = z.object({
  input: moderationStageSchema.optional(),
  output: moderationStageSchema.optional(),
});
export const jobEnrollmentSchema = z.object({
  kind: enrollmentTemplateKindSchema,
  templateVersion: z.string(),
  isSheet: z.boolean(),
  revision: z.string().optional(),
  inputMinorRisk: z.boolean().optional(),
  sourceSheetId: z.string().optional(),
  sheetId: z.string().optional(),
});
export const jobSchema = cloudJobViewSchema.omit({ resultReady: true, sheetId: true }).extend({
  accountId: z.string(), inputDigest: z.string(), quoteId: z.string(),
  skipTrial: z.boolean().optional(),
  kind: z.enum(['image', 'video']).optional(),
  presetId: cloudPresetIdSchema.optional(),
  presetCounted: z.boolean().optional(),
  enrollment: jobEnrollmentSchema.optional(),
  ref: refSchema.nullable(), submittedAt: z.number().nullable(), firstCompletedAt: z.number().nullable(),
  lifecycleSeconds: z.number(), cancelRequested: z.boolean(), lookupEnded: z.boolean(),
  resultHash: z.string().nullable(), evidenceId: z.string().nullable(),
  moderation: jobModerationSchema.optional(),
});
export type CloudJob = z.infer<typeof jobSchema>;
export const jobKey = (account: string, attempt: string) => JSON.stringify([account, attempt]);
export function getJob(store: CloudStore, account: string, id: string) {
  const job = store.get('job', id, jobSchema);
  if (!job || job.accountId !== account) throw new CloudError('CLOUD_JOB_NOT_FOUND', 404);
  return job;
}
export function jobView(job: CloudJob) {
  return cloudJobViewSchema.parse({
    ...job,
    resultReady: job.resultHash !== null && job.state === 'succeeded',
    ...(job.enrollment?.isSheet ? { sheetId: job.id } : {}),
  });
}
