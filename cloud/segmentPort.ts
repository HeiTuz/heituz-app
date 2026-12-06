import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { cloudSegmentSchema, segmentUrlSchema, type SegmentPort } from '../shared/cloud/segments.js';
import { CloudError } from './errors.js';

export function kieSegmentPort(key: string, transport: typeof fetch = fetch): SegmentPort {
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  async function request(url: string, payload?: unknown) {
    const response = await transport(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
      method: payload === undefined ? 'GET' : 'POST',
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    if (!response.ok) throw new CloudError('CLOUD_SEGMENT_UPSTREAM_FAILED', 502);
    const body = z.object({ code: z.number(), data: z.unknown() }).parse(await response.json());
    if (body.code !== 200) throw new CloudError('CLOUD_SEGMENT_UPSTREAM_FAILED', 502);
    return body.data;
  }
  return {
    async submit(image) {
      const upload = z.object({ downloadUrl: segmentUrlSchema }).parse(await request(
        'https://kieai.redpandaai.co/api/file-base64-upload',
        { base64Data: image, uploadPath: 'heituz/segments', fileName: `${randomUUID()}.jpg` }));
      const task = z.object({ taskId: z.string().min(1) }).parse(await request('https://api.kie.ai/api/v1/jobs/createTask',
        { model: 'grok-imagine-image-2-0/segment-map', input: { image_url: upload.downloadUrl } }));
      return task.taskId;
    },
    async inspect(id) {
      const data = z.object({ state: z.enum(['waiting', 'queuing', 'generating', 'success', 'fail']),
        failMsg: z.string().nullish(), resultJson: z.string().nullish() }).parse(
        await request(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(id)}`));
      if (data.state === 'fail') return { state: 'failed', segments: [], code: 'CLOUD_SEGMENT_FAILED' };
      if (data.state !== 'success') return { state: 'running', segments: [], code: null };
      const result = z.object({ resultObject: z.object({ segments: z.array(cloudSegmentSchema).min(1).max(100) }) })
        .parse(JSON.parse(data.resultJson ?? ''));
      const segments = result.resultObject.segments;
      if (new Set(segments.map(item => item.index)).size !== segments.length) throw new CloudError('CLOUD_SEGMENT_RESULT_INVALID', 502);
      return { state: 'ready', segments, code: null };
    },
  };
}
