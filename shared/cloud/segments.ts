import { z } from 'zod';

export const segmentUrlSchema = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.port
    && !/(^localhost$|\.local$|\.localhost$|^[\d.]+$|:)/i.test(url.hostname);
});
export const cloudSegmentSchema = z.object({
  index: z.number().int().nonnegative(), name: z.string().max(200), maskUrl: segmentUrlSchema,
});
export const cloudSegmentViewSchema = z.object({
  id: z.string(), state: z.enum(['running', 'ready', 'failed']),
  segments: z.array(cloudSegmentSchema).max(100), code: z.string().nullable(),
});
export type CloudSegmentView = z.infer<typeof cloudSegmentViewSchema>;
export const segmentInputSchema = z.object({
  image: z.string().max(3 * 1024 * 1024).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/),
}).strict();
export interface SegmentPort {
  submit(image: string): Promise<string>;
  inspect(id: string): Promise<Omit<CloudSegmentView, 'id'>>;
}
