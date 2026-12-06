// Track E: the live-call bundle a person runs after approving its cost.
// Without --yes nothing leaves this process: the plan is printed and fetch is never called.
// With --yes exactly one step runs per invocation against the person's own running HeiTuz server
// on loopback. A submission is sent once and never resent: an unclear outcome (network error, 5xx,
// no terminal state) is recorded as "unknown" and the operator decides in the app (invariant I1).
import { randomUUID } from 'node:crypto';

export const ACCOUNT_APPROVAL = '내 계정 사용량 비용 승인';
// Video rows (matrix group C) are billed apart from images, so they need their own phrase (live-matrix 7.1 step 1).
export const VIDEO_APPROVAL = '내 계정 영상 사용량 비용 승인';
export const LIVE_PROMPT = 'Studio product photograph of one blue ceramic mug on a pure white background, soft neutral lighting, centered, no text or logo.';

const base = { prompt: LIVE_PROMPT, quality: 'low', size: '1024x1024', format: 'png', async: true };

export const STEPS = [
  { id: 'chatgpt-1', approval: ACCOUNT_APPROVAL, body: { ...base, provider: 'oauth', model: 'gpt-6.1-sol', n: 1 },
    observe: ['gpt-6.1-sol 수용 여부, 거절이면 거절 문장 원문', '401이면 재로그인 뒤 같은 요청을 다시 보내지 말고 새 단계로 기록', '429면 본문 모양과 Retry-After'] },
  { id: 'chatgpt-ref', approval: ACCOUNT_APPROVAL, needsRef: true, body: { ...base, provider: 'oauth', model: 'gpt-6.1-sol', n: 1 },
    observe: ['참조 1장 수용 여부', '결과가 참조를 반영했는지(눈으로)'] },
  { id: 'chatgpt-3', approval: ACCOUNT_APPROVAL, body: { ...base, provider: 'oauth', model: 'gpt-6.1-sol', n: 3 },
    observe: ['3장 모두 받았는지, 일부 실패 시 원장 결과', '사용량 표시 변화'] },
  { id: 'grok-1', approval: ACCOUNT_APPROVAL, body: { ...base, provider: 'grok', model: 'grok-imagine-image-2.0', n: 1 },
    observe: ['403이면 본문의 [WKE=...] 접미사 원문', 'respect_moderation 필드 유무', 'deferred 응답 여부', '/v1/image-generation-models가 OAuth로 열리는지(앱 로그)'] },
];

const VALUE_OPTS = { '--server': 'server', '--step': 'step', '--approval': 'approval', '--ref': 'ref', '--supersede': 'supersede', '--out': 'out',
  '--matrix': 'matrix', '--group': 'group', '--max-images': 'maxImages', '--max-videos': 'maxVideos', '--abandon': 'abandon', '--fixtures': 'fixtures', '--accept-k': 'acceptK', '--stage': 'stage', '--after-4k': 'after4k' };

export function parseArgs(argv) {
  const opts = { yes: false, server: null, step: null, approval: null, ref: null, supersede: null, out: 'output/live-check',
    matrix: null, group: null, maxImages: null, maxVideos: null, abandon: null, fixtures: null, acceptK: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--yes') opts.yes = true;
    else if (a in VALUE_OPTS) opts[VALUE_OPTS[a]] = argv[++i] ?? null;
    else throw Error(`unknown argument: ${a}`);
  }
  for (const key of ['maxImages', 'maxVideos']) {
    if (opts[key] === null) continue;
    if (!/^\d+$/.test(opts[key])) throw Error('LIVE_CHECK_MAX_INVALID');
    opts[key] = Number(opts[key]);
  }
  return opts;
}

export function loopbackServer(server) {
  const url = new URL(server);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('LIVE_CHECK_SERVER_NOT_LOOPBACK');
  return url.origin;
}

export function planText() {
  const lines = ['드라이런: 아무 요청도 보내지 않았다. 단계마다 따로 --yes로 실행한다.'];
  for (const s of STEPS) lines.push(`- ${s.id}: ${JSON.stringify({ ...s.body, prompt: '<LIVE_PROMPT>' })}${s.needsRef ? ' + references[1]' : ''}`, ...s.observe.map((o) => `    기록: ${o}`));
  return lines.join('\n');
}

export function validateRun(opts) {
  const step = STEPS.find((s) => s.id === opts.step);
  if (!step) throw Error('LIVE_CHECK_STEP_REQUIRED');
  if (opts.approval !== step.approval) throw Error('LIVE_CHECK_APPROVAL_REQUIRED');
  if (step.needsRef && !opts.ref) throw Error('LIVE_CHECK_REF_REQUIRED');
  return { step, origin: loopbackServer(opts.server ?? '') };
}

async function readJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 2000) }; }
}

// One POST. Anything other than an accepted submission ends the step; nothing is retried here.
// `supersede` is the operator's explicit "generate anew" over one attempt left in doubt (the server's 409 names it).
// The matrix executor writes its ledger intent first, so it passes the `requestId` and the `endpoint` of the row.
export async function submitOnce({ fetchImpl, origin, step, references = undefined, supersede = undefined, endpoint = '/api/generate', requestId = randomUUID() }) {
  const body = { ...step.body, requestId, ...(references ? { references } : {}), ...(supersede ? { supersedesAttemptId: supersede } : {}) };
  try {
    const response = await fetchImpl(`${origin}${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await readJson(response);
    const outcome = response.status === 202 || response.status === 200 ? 'accepted' : response.status >= 500 ? 'unknown' : 'refused';
    return { requestId, httpStatus: response.status, retryAfter: response.headers.get('retry-after'), outcome, response: data };
  } catch (error) {
    return { requestId, httpStatus: null, outcome: 'unknown', error: String(error?.code ?? error?.message ?? error) };
  }
}

// Reads the server's own job view until the request is terminal; GETs only, bounded by attempts.
export async function followJob({ fetchImpl, origin, requestId, attempts = 150, wait }) {
  for (let i = 0; i < attempts; i += 1) {
    let data;
    try {
      data = await readJson(await fetchImpl(`${origin}/api/inflight?includeTerminal=1`));
    } catch (error) {
      // The server went away mid-job (app quit, restart): the result is unknown, never resent.
      return { terminal: false, error: String(error?.code ?? error?.cause?.code ?? error?.message ?? error) };
    }
    const terminal = (data.terminalJobs ?? data.terminal ?? []).find((job) => job.requestId === requestId);
    if (terminal) return { terminal: true, job: terminal };
    await wait();
  }
  return { terminal: false };
}
