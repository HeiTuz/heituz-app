import { loadInstalledMpwWritingPolicy } from '../../lib/mpw/installed-policy.js';
import { legacyMpwStatus, prepareLegacyMpw } from '../../lib/mpw/legacy-http.js';
import { MpwService, MpwError } from '../../lib/mpw/service.js';
import { CLAUDE_MPW_MODELS, DEFAULT_CLAUDE_MPW_MODEL } from '../../lib/mpw/installed-claude.js';
import { CONNECTED_ORIGIN } from './connected-ui-routing.mjs';
import { parseMpwRequestOptions } from '../../lib/mpw/targetResolve.js';
import { MAX_LEGACY_MPW_BODY_BYTES, validateMpwReferences } from '../../lib/mpw/references.js';
import { createMpwSingleFlight } from './mpw-single-flight.mjs';

/** Private Electron-session adapter; no port, credential copying, or server replacement. */
export function createConnectedMpwHandler(forward, loadPolicy = references => loadInstalledMpwWritingPolicy(undefined, references), claude) {
  const singleFlight = createMpwSingleFlight();
  const claudeService = new MpwService(claude ? { claude } : {});
  const fetchLocal = (path, init) => forward(new Request(CONNECTED_ORIGIN + path, {
    ...init, headers: { ...init?.headers, Origin: CONNECTED_ORIGIN }, redirect: 'error',
  }));
  const claudeReady = async () => !!claude?.isReady && await claude.isReady().catch(() => false);
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== CONNECTED_ORIGIN || !['/api/mpw/status', '/api/mpw/prepare'].includes(url.pathname)) return null;
    const origin = request.headers.get('Origin');
    if (origin && origin !== CONNECTED_ORIGIN) return Response.json({ error: { code: 'MPW_DISCONNECTED' } }, { status: 403 });
    try {
      if (url.pathname === '/api/mpw/status' && request.method === 'GET') {
        const view = await legacyMpwStatus(fetchLocal, loadPolicy);
        const ready = await claudeReady();
        return Response.json({ ...view, connected: { ...view.connected, claude: ready },
          defaults: { ...view.defaults, claude: ready ? DEFAULT_CLAUDE_MPW_MODEL : '' },
          models: { ...view.models, claude: ready ? [...CLAUDE_MPW_MODELS] : [] }, claudeAuthVerified: ready });
      }
      if (url.pathname === '/api/mpw/prepare' && request.method === 'POST') {
        const text = await request.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_LEGACY_MPW_BODY_BYTES) throw Error('Invalid request');
        const body = JSON.parse(text);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Invalid request');
        const references = validateMpwReferences(body.references);
        const options = parseMpwRequestOptions(body);
        if (body.engine === 'claude') {
          if (!await claudeReady()) throw new MpwError('MPW_DISCONNECTED', 'AI 에이전트 연결 필요');
          const model = body.model || DEFAULT_CLAUDE_MPW_MODEL;
          if (!CLAUDE_MPW_MODELS.includes(model)) throw new MpwError('MPW_MODEL_REQUIRED', '추론 모델 확인 필요');
          const work = { input: body.input, engine: 'claude', model, references, target: options.target ?? null, variation: options.variation ?? null };
          return Response.json(await singleFlight(work, 'installed-claude-mpw', async () => ({ finalPrompt: await claudeService.prepare(body.input, true, { engine: 'claude', model }, new AbortController().signal, references, options) }), request.signal));
        }
        const policy = await loadPolicy(references.length > 0);
        // The installed HTTP server cannot cancel an upstream computation on disconnect.
        // Keep the physical call alive and coalesce identical retries; cancel only this delivery.
        const work = { input: body.input, engine: body.engine, model: body.model || "", references, target: options.target ?? null, variation: options.variation ?? null };
        return Response.json(await singleFlight(work, policy,
          () => prepareLegacyMpw(body, fetchLocal, async () => policy, new AbortController().signal), request.signal));
      }
      return new Response(null, { status: 405 });
    } catch (error) {
      const allowed = ['MPW_DISCONNECTED', 'MPW_MODEL_REQUIRED', 'MPW_ASSET_UNAVAILABLE', 'MPW_INVALID_FINAL', 'MPW_NEEDS_INPUT', 'MPW_INVALID_INPUT', 'MPW_INVALID_REFERENCE', 'MPW_REFERENCE_UNSUPPORTED', 'MPW_INPUT_TOO_LONG', 'MPW_INVALID_TARGET'];
      const code = request.signal.aborted ? 'MPW_CANCELED' : allowed.includes(error?.code) ? error.code : 'MPW_FAILED';
      return Response.json({ error: { code, message: '프롬프트 향상을 완료하지 못했습니다. 생성은 실행되지 않았습니다.' } }, { status: code === 'MPW_DISCONNECTED' ? 503 : 400 });
    }
  };
}
