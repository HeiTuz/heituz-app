import { getJson } from './matrixServer.mjs';

export async function checkLiveServer(ctx) {
  if (!ctx.requireLiveServer) return null;
  if (ctx.health.liveCheck !== true || ctx.health.offlinePreview || ctx.health.runtime?.oauth?.mode !== 'native') {
    return { reason: 'server-not-ready', rowId: '', detail: 'native transport와 liveCheck 전용 서버가 필요하다.' };
  }
  const providers = new Set(ctx.rows.map(row => row.endpoint === '/api/video/generate' ? 'grok' : row.body?.provider).filter(Boolean));
  for (const [provider, endpoint] of [['oauth', '/api/oauth/status'], ['grok', '/api/grok/status']]) {
    if (!providers.has(provider)) continue;
    const response = await getJson(ctx.fetchImpl, `${ctx.origin}${endpoint}`);
    const auth = response.body?.auth;
    const expires = auth?.expiresAt ? Date.parse(auth.expiresAt) : null;
    const httpStatus = response.body?.upstreamHttpStatus ?? Number(/HTTP (\d{3})/.exec(response.body?.reason ?? '')?.[1] ?? response.status);
    const evidence = { provider, status: response.body?.status ?? null, httpStatus,
      health: auth?.health ?? null, loggedIn: auth?.loggedIn === true, expiresAt: auth?.expiresAt ?? null };
    await ctx.ledger.append({ type: 'preflight', ...evidence });
    if (!response.ok || response.body?.status !== 'ready' || !evidence.loggedIn ||
      ['reauth_required', 'not_logged_in'].includes(evidence.health) || (expires !== null && expires <= Date.now())) {
      return { reason: httpStatus === 429 ? 'rate-limit' : 'auth', rowId: '', ...evidence };
    }
  }
  return null;
}
