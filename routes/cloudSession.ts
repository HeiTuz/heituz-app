import type { Express } from 'express';
import type { RouteRuntimeContext } from '../lib/runtimeContext.js';
import { CloudClientError } from '../lib/cloud/client.js';
import { config } from '../config.js';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consentVersion.js';

/** 동의는 화면에서 체크한 현재 판만 서버로 넘긴다. */
const consentOf = (body: unknown): string | undefined => {
  const version = (body as { consentVersion?: unknown } | undefined)?.consentVersion;
  return version === BETA_CONSENT_VERSION ? version : undefined;
};

export function registerCloudSessionRoutes(app: Express, ctx: Pick<RouteRuntimeContext, 'cloudSession'>): void {
  app.get('/api/cloud/session', (_req, res) => { void ctx.cloudSession?.retryRestore(); res.json(ctx.cloudSession?.state() ?? { state: 'unavailable' }); });
  app.post('/api/cloud/login', async (req, res) => {
    if (!ctx.cloudSession) { res.status(503).json({ state: 'unavailable' }); return; }
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', abort);
    try {
      res.json(await ctx.cloudSession.login(AbortSignal.any([controller.signal, AbortSignal.timeout(config.cloud.loginTimeoutMs)]), consentOf(req.body)));
    } catch (error) {
      const code = error instanceof CloudClientError ? error.code : 'CLOUD_LOGIN_FAILED';
      res.status(error instanceof CloudClientError ? error.status : 502).json({ state: 'error', code });
    } finally { res.off('close', abort); }
  });
  app.post('/api/cloud/consent', async (req, res) => {
    const version = consentOf(req.body);
    if (!ctx.cloudSession) { res.status(503).json({ state: 'unavailable' }); return; }
    if (!version) { res.status(400).json({ state: 'error', code: 'CLOUD_CONSENT_VERSION_INVALID' }); return; }
    try { res.json(await ctx.cloudSession.consent(version)); }
    catch (error) {
      const code = error instanceof CloudClientError ? error.code : 'CLOUD_CONSENT_FAILED';
      res.status(error instanceof CloudClientError ? error.status : 502).json({ state: 'error', code });
    }
  });
  app.post('/api/cloud/logout', async (_req, res) => {
    if (!ctx.cloudSession) { res.json({ state: 'unavailable' }); return; }
    try {
      const result = await ctx.cloudSession.logout();
      res.json(result.remoteRevoked
        ? ctx.cloudSession.state()
        : { state: 'signedOut', warning: 'CLOUD_REMOTE_REVOKE_FAILED' });
    }
    catch { res.status(502).json({ state: 'error', code: 'CLOUD_LOGOUT_FAILED' }); }
  });
}
