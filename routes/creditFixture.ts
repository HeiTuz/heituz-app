import {creditFixtureSettings} from '../lib/credits/fixtureSettings.js';
import { resolve } from 'node:path';
import type { Express, Request, Response, RequestHandler } from 'express';
import type { RuntimeContext } from '../lib/runtimeContext.js';
import { getDb } from '../lib/db.js';
import { createCreditFixtureRuntime, creditFixtureEnabled, type CreditFixtureRuntime } from '../lib/credits/fixtureRuntime.js';
import { loadDevelopmentPolicy } from '../lib/credits/developmentPolicy.js';
import { createFixtureArtifacts } from '../lib/credits/fixtureArtifacts.js';
import type { CreditInput } from '../lib/credits/types.js';
import { APP_ID } from '../lib/appIdentity.js';
const cookieName = 'imggen2_credit_fixture';
function session(req: Request, runtime: CreditFixtureRuntime) {
  const token = (req.headers.cookie ?? '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const accountId = token ? runtime.account(token) : undefined;
  if (!accountId) throw Error('CREDIT_FIXTURE_SESSION_REQUIRED');
  return accountId;
}
function input(body: Record<string, unknown>): CreditInput {
  if (body.accountId !== undefined) throw Error('CREDIT_BODY_IDENTITY_FORBIDDEN');
  const raw = body.input as CreditInput | undefined;
  if (!raw || typeof raw.modelId !== 'string' || typeof raw.prompt !== 'string' || raw.prompt.length > 20_000
    || !raw.options || typeof raw.options.aspectRatio !== 'string' || typeof raw.options.resolution !== 'string'
    || Object.keys(raw).some(key => !['modelId','prompt','options'].includes(key))
    || Object.keys(raw.options).some(key => !['aspectRatio','resolution'].includes(key))) throw Error('CREDIT_INPUT_INVALID');
  return raw;
}
function endpoint(run: (req: Request, res: Response) => unknown): RequestHandler {
  return (req, res) => { Promise.resolve().then(() => run(req, res)).catch(error => {
    const code = error instanceof Error && error.message.startsWith('CREDIT_') ? error.message : 'CREDIT_FIXTURE_ERROR';
    const status = code === 'CREDIT_FIXTURE_SESSION_REQUIRED' ? 401 : code === 'CREDIT_JOB_NOT_FOUND' ? 404 : 409;
    res.status(status).json({ error: { code } });
  }); };
}
export function configureCreditFixtureRoutes(app: Express, ctx: RuntimeContext, injected?: CreditFixtureRuntime) {
  const settings=creditFixtureSettings(ctx.rootDir);
  if (!creditFixtureEnabled() || resolve(ctx.config.storage.configDir) !== settings.configDir) throw Error('CREDIT_FIXTURE_PROFILE_REQUIRED');
  if(process.env.IMGGEN2_CREDIT_FIXTURE_POLICY&&!['kie-development','legacy-fixture'].includes(process.env.IMGGEN2_CREDIT_FIXTURE_POLICY))throw Error('CREDIT_DEVELOPMENT_POLICY_INVALID');
  const policy=process.env.IMGGEN2_CREDIT_FIXTURE_POLICY==='kie-development'?loadDevelopmentPolicy(ctx.config.storage.configDir):undefined;
  const runtime = injected ?? createCreditFixtureRuntime(getDb(), { balance:settings.startingBalance,pricing: process.env.IMGGEN2_CREDIT_FIXTURE_PRICING !== 'missing',...(policy?{policy}:{}) });
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: APP_ID, root: ctx.rootDir, pid: process.pid, creditFixture: true }));
  app.post('/api/credit-fixture/session', endpoint((req, res) => {
    try { session(req, runtime); } catch { res.cookie(cookieName, runtime.newSession(), { httpOnly: true, sameSite: 'strict', path: '/api/credit-fixture', maxAge: 30 * 24 * 60 * 60 * 1000 }); }
    res.json({ fixtureOnly: true });
  }));
  app.get('/api/credit-fixture/status', endpoint((req, res) => res.json({ fixtureOnly: true,
    pricingConfigured: runtime.pricingConfigured, wallet: runtime.store.wallet(session(req, runtime)), models:runtime.models,resolutions:runtime.resolutions,pricingLabel:runtime.pricingLabel,policyVersion:runtime.policyVersion })));
  app.post('/api/credit-fixture/quote', endpoint((req, res) => res.json(runtime.service.quote(session(req, runtime), input(req.body)))));
  registerJobs(app, runtime, createFixtureArtifacts(ctx, runtime));
  app.get('/api/assets', (_req, res) => res.json({ items: [] }));
}
function registerJobs(app: Express, runtime: CreditFixtureRuntime, artifacts: ReturnType<typeof createFixtureArtifacts>) {
  app.get('/api/credit-fixture/jobs', endpoint(async (req, res) => res.json({ jobs: await artifacts.restore(session(req, runtime)) })));
  app.post('/api/credit-fixture/jobs', endpoint(async (req, res) => {
    const accountId = session(req, runtime), body = req.body;
    const data = input(body);
    if (typeof body.quoteId !== 'string' || typeof body.idempotencyKey !== 'string'
      || !['success','failed','unknown'].includes(body.outcome)) throw Error('CREDIT_INPUT_INVALID');
    const job = runtime.service.reserve(accountId, body.quoteId, body.idempotencyKey, data);
    runtime.setOutcome(job.requestId, body.outcome);
    artifacts.track(accountId, job.requestId);
    const executed = await runtime.service.execute(accountId, job.requestId);
    artifacts.track(accountId, job.requestId); res.status(202).json(executed);
  }));
  app.get('/api/credit-fixture/jobs/:id', endpoint(async (req, res) => {
    const accountId = session(req, runtime), requestId = String(req.params.id);
    await runtime.service.reconcile(accountId, requestId);
    const job = await artifacts.save(accountId, requestId);
    artifacts.track(accountId, requestId); res.json(job);
  }));
  app.get('/api/credit-fixture/jobs/:id/image', endpoint(async (req, res) => {
    const bytes = await artifacts.image(session(req, runtime), String(req.params.id));
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.query.download === '1') res.setHeader('Content-Disposition', 'attachment; filename="local-mock.png"');
    res.type('image/png').send(bytes);
  }));
}
