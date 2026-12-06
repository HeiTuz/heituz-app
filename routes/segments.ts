import type { Express } from 'express';
import { z, ZodError } from 'zod';
import { CloudClientError } from '../lib/cloud/client.js';
import { requireRuntimeContext, type RouteRuntimeContext } from '../lib/runtimeContext.js';
import { promoteSegment } from '../lib/segments/promote.js';
import { downloadSegment, SegmentService } from '../lib/segments/service.js';

const inputSchema = z.object({ filename: z.string().min(1).max(4096) }).strict();
const promoteSchema = z.object({ source: z.string().min(1).max(4096), file: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(200).optional() }).strict();
export function registerSegmentRoutes(app: Express, raw: RouteRuntimeContext, injected?: SegmentService) {
  const ctx = requireRuntimeContext(raw);
  const service = injected ?? new SegmentService({
    root: ctx.config.storage.generatedDir, download: downloadSegment,
    cloud: () => {
      if (!ctx.cloudSession?.loggedIn() || !ctx.cloudClient) return null;
      const client = ctx.cloudClient;
      return { submit: (image, signal) => client.segment(image, signal),
        inspect: (id, signal) => client.segmentStatus(id, signal) };
    },
  });
  const handle = (start: boolean) => async (req: import('express').Request, res: import('express').Response) => {
    try {
      const { filename } = inputSchema.parse(start ? req.body : req.query);
      const answer = await (start ? service.start(filename) : service.get(filename));
      res.status(start && answer.state === 'running' ? 202 : 200).json(answer);
    } catch (error) {
      const status = error instanceof CloudClientError ? error.status : error instanceof ZodError ? 400 : 500;
      const code = error instanceof CloudClientError ? error.code : status === 400 ? 'SEGMENT_INPUT_INVALID' : 'SEGMENT_FAILED';
      res.status(status).json({ state: 'failed', items: [], code });
    }
  };
  // Free and local: copies one listed cut-out into the library as a plain image. It never reaches the cloud.
  app.post('/api/segments/promote', async (req, res) => {
    try {
      const input = promoteSchema.parse(req.body);
      const promoted = await promoteSegment(ctx.config.storage.generatedDir, input);
      res.status(promoted.created ? 201 : 200).json(promoted);
    } catch (error) {
      const status = error instanceof CloudClientError ? error.status : error instanceof ZodError ? 400 : 500;
      const code = error instanceof CloudClientError ? error.code : status === 400 ? 'SEGMENT_INPUT_INVALID' : 'SEGMENT_PROMOTE_FAILED';
      res.status(status).json({ code });
    }
  });
  // Free and local: records where each stored cut-out of an older cache sits in the picture. It never reaches the cloud.
  app.post('/api/segments/locate', async (req, res) => {
    try {
      const { filename } = inputSchema.parse(req.body);
      res.json(await service.locate(filename));
    } catch (error) {
      const status = error instanceof CloudClientError ? error.status : error instanceof ZodError ? 400 : 500;
      const code = error instanceof CloudClientError ? error.code : status === 400 ? 'SEGMENT_INPUT_INVALID' : 'SEGMENT_LOCATE_FAILED';
      res.status(status).json({ state: 'failed', items: [], code });
    }
  });
  app.post('/api/segments', handle(true));
  app.get('/api/segments', handle(false));
}
