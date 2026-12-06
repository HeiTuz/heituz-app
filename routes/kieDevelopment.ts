import type { Express } from 'express';
import { configureKieOneShotCheck } from '../lib/kie/oneShotCheck.js';
import type { RuntimeContext } from '../lib/runtimeContext.js';
import { APP_ID } from '../lib/appIdentity.js';

// Operator-only connection check: no provider/auth/jobs routes are mounted.
export function configureKieConnectionCheck(app: Express, ctx: RuntimeContext) {
  if(process.env.IMGGEN2_KIE_LIVE_ONE_SHOT==='1')configureKieOneShotCheck(app,ctx);
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: APP_ID, root: ctx.rootDir,
    pid: process.pid, kieConnectionCheck: true, generationEnabled: process.env.IMGGEN2_KIE_LIVE_ONE_SHOT==='1' }));
  app.get('/api/kie/development/status', (_req, res) => res.json({ configured: !!ctx.kieApiKey }));
}
