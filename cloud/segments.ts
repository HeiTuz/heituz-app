import { randomUUID } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import type { CloudAuth } from './auth.js';
import type { CloudStore } from './store.js';
import { bearer } from './app.js';
import { CloudError } from './errors.js';
import { cloudSegmentViewSchema, segmentInputSchema, type SegmentPort } from '../shared/cloud/segments.js';

const jobSchema = cloudSegmentViewSchema.extend({ accountId: z.string(), taskId: z.string() });
const limitSchema = z.object({ count: z.number(), expiresAt: z.number() });
type Options = { readonly port: SegmentPort | undefined; readonly hourlyLimit: number; readonly now: () => number };

export function mountCloudSegments(app: express.Express, auth: CloudAuth, store: CloudStore, options: Options) {
  const enabled = () => {
    if (!options.port) throw new CloudError('CLOUD_SEGMENT_DISABLED', 503);
    return options.port;
  };
  app.post('/v1/segments', async (req, res) => {
    const accountId = auth.account(bearer(req.headers.authorization)), port = enabled();
    const { image } = segmentInputSchema.parse(req.body);
    store.transaction(() => {
      const time = options.now(), previous = store.get('segment-limit', accountId, limitSchema);
      const limit = previous && previous.expiresAt > time ? previous : { count: 0, expiresAt: time + 3600_000 };
      if (limit.count >= options.hourlyLimit) {
        res.set('Retry-After', String(Math.ceil((limit.expiresAt - time) / 1000)));
        throw new CloudError('CLOUD_SEGMENT_RATE_LIMITED', 429);
      }
      store.put('segment-limit', accountId, { ...limit, count: limit.count + 1 });
    });
    let taskId: string;
    try {
      taskId = await port.submit(image);
    } catch { throw new CloudError('CLOUD_SEGMENT_UPSTREAM_FAILED', 502); }
    const id = randomUUID();
    const job = { id, accountId, taskId, state: 'running' as const, segments: [], code: null };
    const kept = store.transaction(() => {
      if (!store.get('segment-limit', accountId, limitSchema)) return false;
      store.insert('segment-job', id, job);
      return true;
    });
    if (!kept) throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
    res.status(202).json(cloudSegmentViewSchema.parse(job));
  });
  app.get('/v1/segments/:id', async (req, res) => {
    const accountId = auth.account(bearer(req.headers.authorization)), port = enabled();
    const id = z.string().parse(req.params.id), job = store.get('segment-job', id, jobSchema);
    if (!job || job.accountId !== accountId) throw new CloudError('CLOUD_SEGMENT_NOT_FOUND', 404);
    if (job.state !== 'running') { res.json(cloudSegmentViewSchema.parse(job)); return; }
    try {
      const result = cloudSegmentViewSchema.parse({ id, ...await port.inspect(job.taskId) });
      if (!store.get('segment-job', id, jobSchema)) { res.status(404).json({ code: 'CLOUD_SEGMENT_NOT_FOUND' }); return; }
      store.put('segment-job', id, { ...job, ...result });
      res.json(result);
    } catch { throw new CloudError('CLOUD_SEGMENT_UPSTREAM_FAILED', 502); }
  });
}
