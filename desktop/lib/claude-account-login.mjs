import { createClaudeAccountLogin } from '../../lib/mpw/claude-login.js';
import { CONNECTED_ORIGIN } from './connected-ui-routing.mjs';

export { createClaudeAccountLogin };

/** Compose ahead of the main-owned MPW handler; never forward these routes to an API fallback. */
export function createClaudeAccountLoginHandler(login, origin = CONNECTED_ORIGIN) {
  const path = '/api/mpw/accounts/claude/login';
  const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== origin || !(url.pathname === path || url.pathname.startsWith(path + '/'))) return null;
    const source = request.headers.get('Origin');
    if ((source && source !== origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') return reply({ code: 'CLAUDE_LOGIN_FORBIDDEN' }, 403);
    if (url.pathname === path && request.method === 'POST') {
      try {
        const text = await request.text();
        if (Buffer.byteLength(text) > 256) return reply({ code: 'CLAUDE_LOGIN_REQUEST_REQUIRED' }, 400);
        const input = JSON.parse(text);
        if (!input || input.explicitRequest !== true || Object.keys(input).length !== 1) return reply({ code: 'CLAUDE_LOGIN_REQUEST_REQUIRED' }, 400);
        const result = login.start({ explicitRequest: true });
        return reply(result, result.status === 'error' ? 503 : 202);
      } catch { return reply({ code: 'CLAUDE_LOGIN_FAILED' }, 400); }
    }
    const id = url.pathname.slice(path.length + 1);
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) return reply({ code: 'CLAUDE_LOGIN_SESSION_REQUIRED' }, 400);
    if (request.method === 'GET') return reply(login.status(id));
    if (request.method === 'DELETE') return reply(login.cancel(id));
    return reply({ code: 'CLAUDE_LOGIN_METHOD_NOT_ALLOWED' }, 405);
  };
}
