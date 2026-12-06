import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import type { OidcConfig } from '../cloud/oidc.ts';

export async function listenCloud(handler: RequestListener) {
  const server = createServer(handler);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing loopback');
  return { server, base: `http://127.0.0.1:${address.port}`,
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

export async function fakeIdp(now: () => number) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, URLSearchParams>();
  let serial = 0, posts = 0, jwksGets = 0;
  const tweaks: Record<string, unknown> = {};
  const signing = { corrupt: false, kid: 'fixture' };
  const server = await listenCloud(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/authorize') {
      const code = `code-${++serial}`; codes.set(code, url.searchParams);
      const callback = new URL(url.searchParams.get('redirect_uri')!);
      callback.search = new URLSearchParams({ code, state: url.searchParams.get('state')! }).toString();
      res.writeHead(302, { location: callback.href }).end(); return;
    }
    if (url.pathname === '/jwks') {
      jwksGets++;
      res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: signing.kid, alg: 'RS256', use: 'sig' }] })); return;
    }
    posts++;
    let body = ''; for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body), original = codes.get(form.get('code')!);
    codes.delete(form.get('code')!);
    if (!original || original.get('code_challenge') !== createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
      || form.get('redirect_uri') !== original.get('redirect_uri') || form.get('client_id') !== 'fake-client') {
      res.writeHead(400).end(); return;
    }
    const claims = { iss: server.base, sub: 'same-google-subject', aud: 'fake-client',
      iat: now() / 1000, exp: now() / 1000 + 300, nonce: original.get('nonce'), ...tweaks };
    const content = [ { alg: 'RS256', kid: signing.kid }, claims ]
      .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
    const signature = sign('RSA-SHA256', Buffer.from(content), privateKey);
    if (signing.corrupt) signature[0] ^= 1;
    const jwt = `${content}.${signature.toString('base64url')}`;
    res.end(JSON.stringify({ id_token: jwt, access_token: 'not-persisted' }));
  });
  const config: OidcConfig = { clientId: 'fake-client', issuer: server.base, authorizationUrl: `${server.base}/authorize`,
    tokenUrl: `${server.base}/token`, jwksUrl: `${server.base}/jwks`, sessionTtlMs: 3600_000 };
  return { ...server, config, tweaks, signing, posts: () => posts, jwksGets: () => jwksGets };
}
