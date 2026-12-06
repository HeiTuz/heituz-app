import { z } from 'zod';
import { cloudImageInputSchema, type CloudImageInput } from '../../shared/cloud/jobs.js';
import { falEndpointFor } from '../fal/models.js';
import { falSizeRule, seedreamImageSize, type FalTierUpTo2K } from '../fal/size.js';
import { FalError } from '../fal/types.js';

const payloadSchema = z.object({
  prompt: z.string(), output_format: z.enum(['png', 'jpeg', 'webp']),
  quality: z.enum(['low', 'medium', 'high']).optional(),
  image_size: z.object({ width: z.number(), height: z.number() }).optional(),
  image_urls: z.array(z.string()).optional(),
});

/** 큐 포트 계약의 wire 입력을 cloud의 제한된 모델 계약으로 복원한다. 이후 payload 전체도 대조한다. */
export function cloudInputFromFal(
  endpointId: string,
  raw: unknown,
  options?: { readonly maxImageB64Bytes?: number },
): CloudImageInput {
  const payload = payloadSchema.parse(raw);
  const uris = payload.image_urls ?? [];
  if (!cloudImageInputSchema.shape.images.safeParse(uris.map(() => ({ b64: 'AA' }))).success)
    throw new FalError('CLOUD_INPUT_UNSUPPORTED', 'Too many reference images for cloud', { outcome: 'failed' });
  const images = uris.map(uri => {
    const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
    if (!match?.[1]) throw new FalError('CLOUD_INPUT_UNSUPPORTED', 'Cloud requires inline image inputs', { outcome: 'failed' });
    return { b64: match[1] };
  });
  const modelId = cloudImageInputSchema.shape.modelId.options.find(model => falEndpointFor(model, images.length) === endpointId);
  if (!modelId) throw new FalError('CLOUD_MODEL_UNAVAILABLE', 'This model is not available through cloud', { outcome: 'failed' });
  const rule = falSizeRule(modelId);
  const size = (rule?.ratios ?? []).flatMap(ratio => (rule?.tiers ?? []).map(tier => ({ ratio, tier }))).find(({ ratio, tier }) => {
    const pixels = seedreamImageSize(ratio, tier as FalTierUpTo2K);
    return pixels.width === payload.image_size?.width && pixels.height === payload.image_size.height;
  });
  if (!size) throw new FalError('CLOUD_INPUT_UNSUPPORTED', 'Cloud size is not supported', { outcome: 'failed' });
  const schema = options?.maxImageB64Bytes
    ? cloudImageInputSchema.extend({ images: z.array(z.object({ b64: z.string().min(1).max(options.maxImageB64Bytes) })).max(10) })
    : cloudImageInputSchema;
  return schema.parse({ kind: 'image', modelId, prompt: payload.prompt, size: `fal:${size.ratio}:${size.tier}`,
    quality: payload.quality ?? 'medium', format: payload.output_format, images }) as CloudImageInput;
}
