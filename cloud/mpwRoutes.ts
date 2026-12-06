import type express from 'express';
import { z } from 'zod';
import { cloudMpwInputSchema } from '../shared/cloud/mpw.js';
import type { CloudAuth } from './auth.js';
import { bearer } from './app.js';
import type { CloudMpw } from './mpw.js';

export function mountCloudMpw(app: express.Express, auth: CloudAuth, mpw: CloudMpw) {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));
  app.post('/v1/mpw/quotes', async (req, res) => { res.json(await mpw.quote(account(req), cloudMpwInputSchema.parse(req.body))); });
  app.post('/v1/mpw/jobs', async (req, res) => { res.json(await mpw.execute(account(req), req.body)); });
  app.get('/v1/mpw/jobs', (req, res) => { res.json(mpw.byAttempt(account(req), z.string().parse(req.query.clientAttemptId))); });
  app.get('/v1/mpw/jobs/:id', (req, res) => { res.json(mpw.status(account(req), z.string().parse(req.params.id))); });
  app.post('/v1/mpw/jobs/:id/reconcile', async (req, res) => { res.json(await mpw.recover(account(req), z.string().parse(req.params.id))); });
}
