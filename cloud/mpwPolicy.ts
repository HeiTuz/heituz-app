import { loadInstalledMpwPolicy } from '../lib/mpw/installed-policy.js';
import { PINNED_MPW } from '../lib/mpw/pinned.js';
import { validateMpwReferences, validMpwInput, mpwReferenceTask } from '../lib/mpw/references.js';
import { cloudMpwInputSchema } from '../shared/cloud/mpw.js';
import { hashCanonical } from '../lib/engine/hash.js';
import { CloudError } from './errors.js';
import { z } from 'zod';

export const mpwPriceSchema = z.object({ version: z.string().min(1), modelId: z.string().min(1),
  inputTokenMicros: z.number().int().nonnegative(), outputTokenMicros: z.number().int().nonnegative(),
  usdMicrosPerCredit: z.number().int().positive(), referenceMaxTokens: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().positive() });
export type MpwPricePolicy = z.infer<typeof mpwPriceSchema>;
export const normalizedPromptDigest = (text: string) => hashCanonical(text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, ''));
export function mpwCost(policy: MpwPricePolicy, inputTokens: number, outputTokens: number) {
  for (const n of [policy.inputTokenMicros, policy.outputTokenMicros, inputTokens, outputTokens]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new CloudError('MPW_USAGE_INVALID');
  }
  if (!Number.isSafeInteger(policy.usdMicrosPerCredit) || policy.usdMicrosPerCredit <= 0) throw new CloudError('MPW_PRICE_REQUIRED');
  const cost = BigInt(inputTokens) * BigInt(policy.inputTokenMicros) + BigInt(outputTokens) * BigInt(policy.outputTokenMicros);
  return Number((cost + BigInt(policy.usdMicrosPerCredit) - 1n) / BigInt(policy.usdMicrosPerCredit));
}
export async function prepareCloudMpw(raw: unknown, policy: MpwPricePolicy) {
  mpwPriceSchema.parse(policy);
  const input = cloudMpwInputSchema.parse(raw);
  if (input.version !== PINNED_MPW.version || input.manifestSha256 !== PINNED_MPW.manifestSha256) throw new CloudError('MPW_VERSION_MISMATCH');
  const references = validateMpwReferences(input.references);
  validMpwInput(input.input, references);
  const systemPrompt = await loadInstalledMpwPolicy(undefined, references.length > 0);
  const content = mpwReferenceTask(input.input, references);
  // 이 바이트 상한과 이미지 토큰 상한을 지키는 어댑터만 주입한다. 실제 모델 검증은 배포 게이트다.
  const inputTokenLimit = Buffer.byteLength(systemPrompt + content) + references.length * policy.referenceMaxTokens;
  const chargeCredits = mpwCost(policy, inputTokenLimit, policy.maxOutputTokens);
  if (chargeCredits <= 0 || !Number.isSafeInteger(policy.maxOutputTokens) || policy.maxOutputTokens <= 0
    || !Number.isSafeInteger(policy.referenceMaxTokens) || policy.referenceMaxTokens < 0) throw new CloudError('MPW_PRICE_REQUIRED');
  return { input, references, systemPrompt, content, inputTokenLimit, chargeCredits, inputDigest: hashCanonical(input),
    policyVersion: hashCanonical({ policy, mpw: PINNED_MPW }) };
}
