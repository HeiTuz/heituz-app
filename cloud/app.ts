import express from 'express';
import { z, ZodError } from 'zod';
import type { CloudAuth } from './auth.js';
import type { RevokeIdentityHook } from './accountDeletion.js';
import { CloudError } from './errors.js';

export function bearer(header: string | undefined) {
  if (!header?.startsWith('Bearer ')) throw new CloudError('CLOUD_SESSION_REQUIRED', 401);
  return header.slice(7);
}
const rawBodies = new WeakMap<express.Request, Buffer>();
/** 서명을 검증하는 webhook은 파싱 전 원문이 필요하다. JSON 본문만 원문을 남긴다. */
export const rawBodyOf = (req: express.Request) => rawBodies.get(req);
export function cloudAppOptionsFromEnv(env: NodeJS.ProcessEnv) {
  const config = z.object({
    IMGGEN2_CLOUD_AUTH_BODY_BYTES: z.coerce.number().int().positive().default(16384),
    IMGGEN2_CLOUD_AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(20),
    IMGGEN2_CLOUD_AUTH_RATE_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    IMGGEN2_CLOUD_JOB_BODY_BYTES: z.coerce.number().int().positive().default(42 * 1024 * 1024),
    IMGGEN2_CLOUD_TRUST_PROXY: z.enum(['0', '1']).default('0'),
  }).parse(env);
  return { authBodyBytes: config.IMGGEN2_CLOUD_AUTH_BODY_BYTES, authRateLimit: config.IMGGEN2_CLOUD_AUTH_RATE_LIMIT,
    authRateWindowMs: config.IMGGEN2_CLOUD_AUTH_RATE_WINDOW_MS, jobBodyBytes: config.IMGGEN2_CLOUD_JOB_BODY_BYTES,
    trustProxy: config.IMGGEN2_CLOUD_TRUST_PROXY === '1' };
}
type AppOptions = Partial<ReturnType<typeof cloudAppOptionsFromEnv>> & {
  readonly now?: () => number;
  readonly ready?: () => void;
  readonly log?: (entry: { code: string; path: string }) => void;
  readonly onRevokeIdentity?: RevokeIdentityHook;
};
function authLimiter(limit: number, windowMs: number, now: () => number): express.RequestHandler {
  const clients = new Map<string, { count: number; expiresAt: number }>();
  return (req, res, next) => {
    const time = now();
    for (const [ip, value] of clients) if (value.expiresAt <= time) clients.delete(ip);
    // 프록시 헤더는 IMGGEN2_CLOUD_TRUST_PROXY=1일 때 바로 앞 프록시 한 단계만 믿는다.
    const ip = req.ip ?? req.socket.remoteAddress ?? '';
    const client = clients.get(ip) ?? { count: 0, expiresAt: time + windowMs };
    clients.set(ip, client);
    if (++client.count > limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((client.expiresAt - time) / 1000))));
      next(new CloudError('CLOUD_AUTH_RATE_LIMITED', 429)); return;
    }
    next();
  };
}
function errorStatus(error: unknown) {
  if (error instanceof CloudError) return error.status;
  if (error instanceof ZodError) return 400;
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 ? status : 500;
}

/** MPW를 포함한 크레딧 변경 요청은 본문과 동의 검사보다 먼저 등록을 확인한다. */
function creditBetaGuard(auth: CloudAuth): express.RequestHandler {
  return (req, _res, next) => {
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    const creditRoute = path === '/v1/quotes' || path === '/v1/jobs' || path === '/v1/wallet/daily-free' || path.startsWith('/v1/mpw/');
    if (mutation && creditRoute && auth.creditAccess('').creditAccess !== undefined
      && auth.creditAccess(auth.account(bearer(req.headers.authorization))).creditAccess === false) {
      throw new CloudError('CLOUD_CREDIT_BETA_REQUIRED', 403);
    }
    next();
  };
}

function mountAccountRoutes(
  app: express.Express,
  auth: CloudAuth,
  options: AppOptions,
  log: (entry: { code: string; path: string }) => void,
) {
  app.post('/v1/auth/start', (req, res) => { res.json(auth.start(req.body)); });
  app.post('/v1/auth/finish', async (req, res) => { res.json(await auth.finish(req.body)); });
  app.post('/v1/auth/native/challenge', (req, res) => { res.json(auth.startNative(req.body)); });
  app.post('/v1/auth/native', async (req, res) => { res.json(await auth.finishNative(req.body)); });
  app.get('/v1/session', (req, res) => {
    const token = bearer(req.headers.authorization);
    const accountId = auth.account(token);
    const platform = auth.sessionPlatform(token, false);
    res.json({ accountId, ...(platform !== undefined ? { platform } : {}), ...auth.creditAccess(accountId) });
  });
  app.post('/v1/session/refresh', (req, res) => { res.json(auth.refresh(bearer(req.headers.authorization))); });
  app.delete('/v1/session', (req, res) => { auth.revoke(bearer(req.headers.authorization)); res.sendStatus(204); });
  app.delete('/v1/account', async (req, res) => {
    const accountId = auth.account(bearer(req.headers.authorization), { allowSuspended: true });
    await auth.deleteAccount(accountId, {
      ...(options.onRevokeIdentity ? { onRevokeIdentity: options.onRevokeIdentity } : {}),
      onRevokeError: () => log({ code: 'CLOUD_REVOKE_IDENTITY_FAILED', path: req.path }),
    });
    res.json({ deleted: true, accountId });
  });
}

export function createCloudApp(auth: CloudAuth, mount?: (app: express.Express) => void, options: AppOptions = {}) {
  const config = { ...cloudAppOptionsFromEnv({}), ...options };
  const log = options.log ?? (entry => console.error(JSON.stringify(entry)));
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/v1/auth', authLimiter(config.authRateLimit, config.authRateWindowMs, options.now ?? Date.now),
    express.json({ limit: config.authBodyBytes }));
  app.use(creditBetaGuard(auth));
  const largeBody = express.json({ limit: config.jobBodyBytes });
  app.use('/v1/quotes', largeBody);
  app.use('/v1/jobs', largeBody);
  app.use('/v1/segments', express.json({ limit: 3 * 1024 * 1024 }));
  app.use(express.json({ limit: config.authBodyBytes, verify: (req, _res, buf) => { rawBodies.set(req as express.Request, buf); } }));
  app.get('/health', (_req, res) => { res.json({ app: 'imggen2-cloud', schema: 1 }); });
  app.get('/ready', (_req, res) => {
    try {
      if (!options.ready) throw new CloudError('CLOUD_DB_NOT_READY', 503);
      options.ready();
      res.json({ ready: true });
    } catch { throw new CloudError('CLOUD_DB_NOT_READY', 503); }
  });
  mountAccountRoutes(app, auth, options, log);
  mount?.(app);
  app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = errorStatus(error);
    const code = error instanceof CloudError ? error.code : status === 413 ? 'CLOUD_BODY_TOO_LARGE'
      : status < 500 ? 'CLOUD_INPUT_INVALID' : 'CLOUD_INTERNAL_ERROR';
    log({ code, path: req.path });
    res.status(status).json({ code });
  });
  return app;
}
