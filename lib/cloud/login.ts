import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { authStartResponseSchema, deviceSessionSchema } from '../../shared/cloud/auth.js';

/** Electron 호출자는 shell.openExternal을 주입한다. 자격 증명/CLI 세션은 읽지 않는다. */
export async function loginToCloud(baseUrl: string, openBrowser: (url: string) => Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  const origin = new URL(baseUrl);
  if (origin.username || origin.password || (origin.protocol !== 'https:'
    && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) throw new Error('CLOUD_ORIGIN_INVALID');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer();
  const listening = once(server, 'listening', { signal });
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('CLOUD_LOOPBACK_UNAVAILABLE');
  try {
    const started = authStartResponseSchema.parse(await post(baseUrl, '/v1/auth/start', {
      redirectUri: `http://127.0.0.1:${address.port}/callback`, codeChallenge: challenge,
    }, signal));
    signal.throwIfAborted();
    const callback = new Promise<{ code: string; state: string }>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      server.on('close', () => signal.removeEventListener('abort', abort));
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const code = url.searchParams.get('code'), state = url.searchParams.get('state');
        if (req.method !== 'GET' || url.pathname !== '/callback' || !code || state !== started.state) {
          res.writeHead(400).end(); return;
        }
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('HeiTuz 로그인 처리 중. 앱으로 돌아가세요.');
        resolve({ code, state });
      });
    });
    const [, result] = await Promise.all([openBrowser(started.authorizationUrl), callback]);
    return deviceSessionSchema.parse(await post(baseUrl, '/v1/auth/finish', { ...result, codeVerifier: verifier }, signal));
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
async function post(base: string, path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(new URL(path, base), { method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`CLOUD_LOGIN_REJECTED:${response.status}`);
  return response.json();
}
