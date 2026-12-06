// Live matrix executor: runs one group's rows in order against the person's own
// loopback server, one POST per row and never a resend, and applies the counting rules and stop conditions of 7.2.
// Every decision is read back from output/live-check/<matrix>/ledger.jsonl, so a restart skips what already has a receipt.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { ACCOUNT_APPROVAL, VIDEO_APPROVAL, followJob, loopbackServer, submitOnce } from './liveCalls.mjs';
import { Ledger, acquireLock, readLedger } from './matrixLedger.mjs';
import { createFileJudge } from './matrixJudge.mjs';
import { chargeOf, classify, defaultJudge } from './matrixOutcome.mjs';
import { GROUP_SCOPE, decideRow, executionOrder, scopeGroups, unitOf, worstCaseUnits } from './matrixPlan.mjs';
import { assertFixtures, bodySummary, buildFields } from './matrixRequest.mjs';
import { writeReview } from './matrixReport.mjs';
import { readVideoReceipt } from './matrixVideo.mjs';
import { changeSetting, readHealth, readSetting, restoreSetting, runPreflight } from './matrixServer.mjs';
import { acceptFourK, FOUR_K_APPROVAL, fourKDetails, needsFourKReview, stageGroup, stageRows } from './matrixStages.mjs';
import { checkLiveServer } from './matrixAuth.mjs';
import { quotaSnapshot, quotaDelta } from './matrixQuota.mjs';
import { followAndCancel } from './matrixCancel.mjs';

export const FOLLOW_INTERVAL_MS = 2000;
// Polling budget per unit (9절 7번): a video row is followed for up to 30 minutes, an image row 5 minutes, or the deadline a row raised plus two minutes.
export const VIDEO_FOLLOW_MS = 30 * 60 * 1000;
const APPROVALS = { main: ACCOUNT_APPROVAL, merge: ACCOUNT_APPROVAL, video: VIDEO_APPROVAL };
export const STOP_MESSAGES = {
  'four-k-review': '첫 4k 결과와 같은 레인의 앞선 2k 사용량을 기록했다. 차감 폭을 검토한 사람의 계속 승인 전에는 다음 줄을 보내지 않는다.',
  unknown: '결과가 확인되지 않은 줄이 있다. 앱 기록·사용량을 확인한 뒤 --supersede <attemptId>(다시 보내기) 또는 --abandon <attemptId>(버리고 계속)로 정한다.',
  'blocked-unknown': '결과가 확인되지 않은 줄이 남아 있어 아무것도 보내지 않았다. --supersede 또는 --abandon으로 먼저 정한다.',
  auth: '401·403이 나왔다. 재로그인한 뒤 다시 실행하면 이 줄은 건너뛰고 다음 줄부터 이어 간다.',
  'rate-limit': '429가 나왔다. Retry-After를 확인하고 기다린 뒤 다시 실행한다. 작업 안에서 난 429는 서버 meta에 retryAfter가 없으면 null이므로 앱 기록에서 본문을 본다.',
  'post-billing-failures': '과금 뒤 실패가 연속 2줄이다. 원인을 본 뒤 다시 실행한다.',
  'guard-leak': '앱 가드가 막지 못했다(상류로 나갔을 수 있다). 가드를 고치기 전에는 이어 가지 않는다.',
  'model-fallback': '영상이 다른 모델로 대체됐다(2편으로 셈). 탐색 서버의 fallback 차단을 확인한다.',
  'model-unverified': '완료된 영상의 모델 필드(requestedModel·effectiveModel·modelFallback)를 읽지 못해 멈췄다. 앱 기록에서 대체 여부를 확인한 뒤 다시 실행한다(이 줄은 영수증이 있어 다시 보내지 않는다).',
  'k-drift': '레인 배율 k가 처음 값에서 3% 넘게 움직였다(2.2). 등급 줄을 돌리기 전에 경계를 다시 정한다. 판정 근거는 verdicts.jsonl의 calibration. 검토한 뒤 --accept-k <레인>(gpt 등)으로 받아들이기 전에는 다시 시작해도 계속 멈춘다.',
  'config-restore-failed': '서버 설정을 원래 값으로 되돌리지 못했다. 직접 복원한 뒤 다시 실행한다.',
  'max-images': '승인한 최대 이미지 장수에 닿았다.',
  'max-videos': '승인한 최대 영상 편수에 닿았다.',
};

export function validateMatrixRun(opts, matrix) {
  if (opts.step) throw Error('LIVE_CHECK_STEP_WITH_MATRIX');
  if (opts.stage && opts.group) throw Error('LIVE_CHECK_STAGE_WITH_GROUP');
  if (opts.after4k != null && opts.after4k !== FOUR_K_APPROVAL) throw Error('LIVE_CHECK_FOUR_K_APPROVAL_REQUIRED');
  const group = opts.stage ? stageGroup(opts.stage) : opts.group;
  const scope = GROUP_SCOPE[group];
  if (!scope || !matrix.rows.some((row) => row.group === group)) throw Error('LIVE_CHECK_GROUP_REQUIRED');
  if (scope === 'key') throw Error('LIVE_CHECK_GROUP_UNSUPPORTED');
  if (opts.approval !== APPROVALS[scope]) throw Error('LIVE_CHECK_APPROVAL_REQUIRED');
  const origin = loopbackServer(opts.server ?? '');
  const unit = scope === 'video' ? 'video' : 'image';
  const max = unit === 'video' ? opts.maxVideos : opts.maxImages;
  if (!Number.isInteger(max) || max < 0) throw Error(unit === 'video' ? 'LIVE_CHECK_MAX_VIDEOS_REQUIRED' : 'LIVE_CHECK_MAX_IMAGES_REQUIRED');
  return { group, origin, limit: { image: opts.maxImages ?? 0, video: opts.maxVideos ?? 0 }, ...(opts.stage ? { stage: opts.stage } : {}), ...(opts.after4k ? { after4k: opts.after4k } : {}) };
}

// The ledger holds the receipts and the running count against the approved maximum, so its place must not depend on the cwd:
// a relative --out (and the default) is read from the repository root.
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const matrixDir = (opts) => join(isAbsolute(opts.out) ? opts.out : resolve(REPO_ROOT, opts.out), basename(opts.matrix, '.json'));
export const ledgerPathFor = (opts) => join(matrixDir(opts), 'ledger.jsonl');
export const fixturesDirFor = (opts) => opts.fixtures ?? join(matrixDir(opts), 'fixtures');

const unique = (words) => [...new Set(words)];
const matches = (entry, id) => entry.attemptId === id || entry.requestId === id;

/**
 * @param {Record<string, any>} [detail]
 * @returns {Promise<{ reason: string, rowId: string, [key: string]: any }>}
 */
async function stopRun(ctx, reason, rowId, detail = {}) {
  await ctx.ledger.append({ type: 'stop', reason, rowId, group: ctx.group, ...detail });
  return { reason, rowId, ...detail };
}

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// An entry is put back only on the server it was recorded for; entries of another origin (or without one) stay open and are reported.
// A value that already reads as `before` (restored by hand) is not written again.
async function restoreDangling(ctx) {
  for (const entry of ctx.ledger.danglingConfigs()) {
    if (entry.origin !== ctx.origin) {
      ctx.foreignConfigs.push({ rowId: entry.rowId, origin: entry.origin ?? null });
      continue;
    }
    const now = await readSetting(ctx.fetchImpl, ctx.origin, entry);
    const same = now !== null && sameValue(now.value, entry.value);
    if (!same && !(await restoreSetting(ctx.fetchImpl, ctx.origin, entry))) return stopRun(ctx, 'config-restore-failed', entry.rowId);
    await ctx.ledger.append({ type: 'config', phase: 'restored', rowId: entry.rowId, recovered: true });
  }
  return null;
}

/** --abandon / --supersede name an unknown row by its attempt id (or the request id the ledger holds when the server named none). */
async function applyResolutions(ctx) {
  const inScope = () => ctx.ledger.unresolved().filter((entry) => ctx.scope.includes(ctx.rowsById.get(entry.rowId)?.group));
  if (ctx.abandon) {
    const hit = inScope().find((entry) => matches(entry, ctx.abandon));
    if (!hit) throw Error('LIVE_CHECK_ABANDON_NOT_FOUND');
    await ctx.ledger.append({ type: 'row', phase: 'abandon', rowId: hit.rowId, group: hit.group, status: 'abandoned', final: true, verdicts: [], abandonedRequestId: hit.requestId, attemptId: hit.attemptId ?? null });
  }
  if (ctx.supersede) {
    const hit = inScope().find((entry) => entry.attemptId === ctx.supersede && ctx.rows.some((row) => row.id === entry.rowId));
    if (!hit) throw Error(inScope().some((entry) => matches(entry, ctx.supersede)) ? 'LIVE_CHECK_ATTEMPT_ID_UNKNOWN' : 'LIVE_CHECK_SUPERSEDE_NOT_FOUND');
    ctx.supersedeRow = hit.rowId;
  }
  const left = ctx.ledger.unresolved().filter((entry) => entry.rowId !== ctx.supersedeRow);
  return left.length ? stopRun(ctx, 'blocked-unknown', left[0].rowId) : null;
}

export const followAttemptsFor = (ctx, row) => {
  const set = ctx.followAttempts?.[unitOf(row)];
  if (set) return set;
  if (unitOf(row) === 'video') return Math.ceil(VIDEO_FOLLOW_MS / FOLLOW_INTERVAL_MS);
  const deadline = Number(row.probeEnv?.IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS ?? 0);
  return deadline ? Math.ceil((deadline + 120000) / FOLLOW_INTERVAL_MS) : 150;
};

const jobSummary = (follow) => (follow?.job
  ? { status: follow.job.status, phase: follow.job.phase, httpStatus: follow.job.httpStatus, errorCode: follow.job.errorCode, durationMs: follow.job.durationMs, meta: follow.job.meta }
  : follow ? { terminal: false, error: follow.error ?? null } : null);

/** The change-and-restore wrapper of a config row (9절 8번): the old value is in the ledger before anything is touched. */
async function withConfig(ctx, row, work) {
  const spec = row.config;
  if (!spec) return { result: await work() };
  const before = await readSetting(ctx.fetchImpl, ctx.origin, spec);
  if (!before) return { skip: 'skipped-config-unreadable' };
  await ctx.ledger.append({ type: 'config', phase: 'before', rowId: row.id, origin: ctx.origin, path: spec.path, write: spec.write, field: spec.field, value: before.value, set: spec.value });
  const restore = async () => {
    const ok = await restoreSetting(ctx.fetchImpl, ctx.origin, { path: spec.path, write: spec.write, field: spec.field, value: before.value });
    if (ok) await ctx.ledger.append({ type: 'config', phase: 'restored', rowId: row.id });
    return ok;
  };
  // A PATCH the server accepted but did not apply would bill the row under the old setting: read the new value back before sending.
  const applied = (await changeSetting(ctx.fetchImpl, ctx.origin, spec)) && sameValue((await readSetting(ctx.fetchImpl, ctx.origin, spec))?.value, spec.value);
  if (!applied) return (await restore()) ? { skip: 'skipped-config-change-failed' } : { restoreFailed: true };
  let result;
  let failure = null;
  try { result = await work(); } catch (error) { failure = error; }
  const restored = await restore();
  return { result, failure, restoreFailed: !restored };
}

async function transmit(ctx, row, fields, supersede, requestId) {
  const unit = unitOf(row);
  await ctx.ledger.append({ type: 'row', phase: 'intent', rowId: row.id, group: row.group, requestId, reserved: { [unit]: worstCaseUnits(row) }, supersedes: supersede ?? null, body: bodySummary(row, fields) });
  const submission = await submitOnce({ fetchImpl: ctx.fetchImpl, origin: ctx.origin, step: { body: fields }, supersede: supersede ?? undefined, endpoint: row.endpoint, requestId });
  const follow = submission.outcome === 'accepted' && row.action === 'cancel-midflight'
    ? await followAndCancel(ctx, row, requestId, followAttemptsFor(ctx, row)) : submission.outcome === 'accepted' || row.guard
    ? await followJob({ fetchImpl: ctx.fetchImpl, origin: ctx.origin, requestId, attempts: row.guard ? 1 : followAttemptsFor(ctx, row), wait: ctx.wait })
    : null;
  if (follow?.terminal && row.endpoint === '/api/video/generate') follow.video = await readVideoReceipt({ fetchImpl: ctx.fetchImpl, origin: ctx.origin, requestId, job: follow.job, wait: ctx.wait });
  return { submission, follow };
}

async function skipRow(ctx, row, status, final, detail = {}) {
  await ctx.ledger.append({ type: 'row', phase: 'skip', rowId: row.id, group: row.group, status, final, ...detail });
  ctx.summary.skipped[row.id] = status;
  return null;
}

function stopReasonOf(ctx, cls, restoreFailed) {
  ctx.streak = cls.words.includes('post-billing-failure') ? ctx.streak + 1 : 0;
  if (restoreFailed) return 'config-restore-failed';
  if (cls.stop) return cls.stop;
  return ctx.streak >= 2 ? 'post-billing-failures' : null;
}

async function sendRow(ctx, row, supersede) {
  const unit = unitOf(row);
  const spent = ctx.ledger.spent(unit, unit === 'video' ? ['P0', 'C'] : ctx.scope, ctx.rowsById);
  const requested = worstCaseUnits(row);
  if (spent + requested > ctx.limit[unit]) return stopRun(ctx, `max-${unit}s`, row.id, { spent, requested, limit: ctx.limit[unit] });
  const preflight = await runPreflight(ctx.fetchImpl, ctx.origin, row.preflight, row.fixtures?.length ?? 0);
  if (preflight) return skipRow(ctx, row, preflight, false);
  let fields;
  try {
    fields = await buildFields({ row, matrix: ctx.matrix, fixturesDir: ctx.fixturesDir, fetchImpl: ctx.fetchImpl, origin: ctx.origin });
  } catch (error) {
    return skipRow(ctx, row, 'skipped-request-unbuildable', false, { error: String(error?.message ?? error) });
  }
  const requestId = randomUUID();
  const beforeQuota = await quotaSnapshot(ctx, row, 'before');
  if (beforeQuota?.stop) return stopRun(ctx, beforeQuota.stop, row.id, { httpStatus: beforeQuota.httpStatus });
  const done = await withConfig(ctx, row, () => transmit(ctx, row, fields, supersede, requestId));
  if (done.skip) return skipRow(ctx, row, done.skip, false);
  // A restore that failed ends the run even when the row itself threw: the setting is still changed, and the ledger still holds config/before for the next start.
  if (done.restoreFailed && !done.result) return stopRun(ctx, 'config-restore-failed', row.id, done.failure ? { error: String(done.failure?.message ?? done.failure) } : {});
  if (done.failure) throw done.failure;
  const afterQuota = await quotaSnapshot(ctx, row, 'after');
  return settle(ctx, row, { ...done.result, requestId, supersede, restoreFailed: done.restoreFailed, quota: { before: beforeQuota, after: afterQuota, delta: quotaDelta(beforeQuota, afterQuota) } });
}

async function settle(ctx, row, { submission, follow, requestId, supersede, restoreFailed, quota }) {
  const cls = classify(row, submission, follow);
  const words = unique([...cls.words, ...(await ctx.judge({ row, cls, submission, follow, requestId, origin: ctx.origin, fetchImpl: ctx.fetchImpl, fixturesDir: ctx.fixturesDir }))]);
  if (follow?.job?.meta?.cancelWindowMissed) { words.splice(0, words.length, ...words.filter(word => word !== 'pass'), 'cancel-window-missed'); }
  await ctx.ledger.append({
    type: 'row', phase: 'result', rowId: row.id, group: row.group, requestId, status: 'sent', final: true, outcome: cls.outcome, verdicts: words,
    counted: chargeOf(row, cls), httpStatus: cls.httpStatus, retryAfter: cls.retryAfter, attemptId: cls.attemptId, wke: cls.wke, supersedes: supersede ?? null,
    ...(cls.timeoutScope ? { timeoutScope: cls.timeoutScope } : {}), response: submission.response ?? null, error: submission.error ?? null, job: jobSummary(follow),
    ...(follow?.video ? { video: follow.video } : {}), quota,
  });
  ctx.summary.sent.push({ id: row.id, outcome: cls.outcome });
  const reason = stopReasonOf(ctx, cls, restoreFailed) ?? quota?.after?.stop ?? (words.includes('k-drift') ? 'k-drift' : needsFourKReview(ctx.ledger) ? 'four-k-review' : null);
  if (reason === 'four-k-review') return stopRun(ctx, reason, row.id, fourKDetails(ctx.ledger));
  return reason ? stopRun(ctx, reason, row.id, { httpStatus: cls.httpStatus, retryAfter: cls.retryAfter, wke: cls.wke }) : null;
}

async function processRow(ctx, row) {
  const decision = decideRow(row, ctx);
  if (decision.action === 'done') return null;
  if (decision.action === 'skip') return skipRow(ctx, row, decision.status, decision.final, { on: decision.on });
  if (decision.action === 'record') {
    await ctx.ledger.append({ type: 'row', phase: 'record', rowId: row.id, group: row.group, status: 'recorded', final: true, verdicts: ['recorded'] });
    return null;
  }
  if (decision.action === 'in-doubt') {
    return row.id === ctx.supersedeRow ? sendRow(ctx, row, decision.entry.attemptId) : stopRun(ctx, 'blocked-unknown', row.id);
  }
  return sendRow(ctx, row, undefined);
}

async function prepareRun(args) {
  const { matrix, group, hasTool } = args;
  const rowsById = new Map(matrix.rows.map((row) => [row.id, row]));
  const rows = args.stage ? stageRows(matrix.rows, args.stage) : executionOrder(matrix.rows, group);
  const gates = matrix.groupGates ?? {};
  const tools = new Set(Object.values(gates).map((gate) => gate.requiresTool).filter(hasTool));
  const ledger = new Ledger(args.ledgerPath, await readLedger(args.ledgerPath));
  return {
    ...args, rows, rowsById, health: null, gates, tools, ladders: matrix.ladders ?? {}, scope: scopeGroups(group), streak: 0, supersedeRow: null, foreignConfigs: [],
    ledger, summary: { sent: [], skipped: {} },
  };
}

/**
 * @param {{ matrix: object, group: string, origin: string, limit: {image: number, video: number}, ledgerPath: string, fixturesDir: string,
 *   supersede?: string|null, abandon?: string|null, acceptK?: string|null, fetchImpl?: typeof fetch, wait?: () => Promise<void>, hasTool?: (name: string) => boolean,
 *   judge?: Function, followAttempts?: {image?: number, video?: number}, stage?: string, after4k?: string, requireLiveServer?: boolean }} args
 */
export async function runMatrix(args) {
  const release = await acquireLock(args.ledgerPath); // one executor per ledger: a second one would read the ledger before the first writes its intent
  try {
    return await runLocked(args);
  } finally {
    await release();
  }
}

/**
 * 7.1 step 2: a setting an earlier run left changed is put back before anything else can fail or send (fixtures, ledger binding, resolutions).
 * Without such a setting nothing is sent before the fixtures are known to be there.
 */
async function startChecks(ctx) {
  if (ctx.ledger.danglingConfigs().length > 0) {
    ctx.health = await readHealth(ctx.fetchImpl, ctx.origin); // a settings write goes only to a HeiTuz server
    const stopped = await restoreDangling(ctx);
    if (stopped) return stopped;
  }
  await assertFixtures(ctx.rows, ctx.fixturesDir);
  await ctx.ledger.bindMatrix(createHash('sha256').update(JSON.stringify(ctx.matrix)).digest('hex'));
  await correctKnownGuardReceipt(ctx);
  ctx.health ??= await readHealth(ctx.fetchImpl, ctx.origin);
  const auth = await checkLiveServer(ctx);
  if (auth) return stopRun(ctx, auth.reason, auth.rowId, auth);
  return judgeStartCheck(ctx);
}

async function correctKnownGuardReceipt(ctx) {
  const prior = ctx.ledger.latest.get('P0-3'), row = ctx.rowsById.get('P0-3');
  if (!row || prior?.outcome !== 'leaked' || prior.httpStatus !== 400 || prior.response?.code !== 'REF_TOO_MANY') return;
  const cls = classify(row, { outcome: 'refused', httpStatus: prior.httpStatus, response: prior.response }, { job: prior.job });
  if (cls.stop || !cls.words.includes('pass')) return;
  await ctx.ledger.append({ ...prior, outcome: cls.outcome, verdicts: cls.words, counted: chargeOf(row, cls),
    correction: { reason: 'common-reference-guard-before-provider-guard', previousAt: prior.at, previousOutcome: prior.outcome,
      previousCounted: prior.counted, source: 'lib/generatePipeline.ts:validateAndNormalizeRefs before dispatch' } });
}

// The judge's own files are read before the first send. A drifted k stays a stop until a person accepts it (2.2), not only in the run that measured it.
async function judgeStartCheck(ctx) {
  const drifted = (await ctx.judge.prepare?.({ acceptK: ctx.acceptK })) ?? [];
  return drifted.length ? stopRun(ctx, 'k-drift', drifted[0].rowId, { lanes: drifted.map((entry) => entry.lane) }) : null;
}

async function runLocked(args) {
  const ctx = await prepareRun({ fetchImpl: fetch, wait: () => delay(FOLLOW_INTERVAL_MS), hasTool: () => true, judge: defaultJudge, supersede: null, abandon: null, acceptK: null, ...args });
  let stopped = await startChecks(ctx);
  stopped ??= await applyResolutions(ctx);
  if (!stopped) await acceptFourK(ctx.ledger, ctx.after4k);
  if (!stopped && needsFourKReview(ctx.ledger)) stopped = await stopRun(ctx, 'four-k-review', fourKDetails(ctx.ledger).fourKRow, fourKDetails(ctx.ledger));
  for (let i = 0; !stopped && i < ctx.rows.length; i += 1) stopped = await processRow(ctx, ctx.rows[i]);
  const spent = { image: ctx.ledger.spent('image', ctx.scope, ctx.rowsById), video: ctx.ledger.spent('video', ['P0', 'C'], ctx.rowsById) };
  return { group: ctx.group, stopped, sent: ctx.summary.sent, skipped: ctx.summary.skipped, spent, limit: ctx.limit, ledgerPath: ctx.ledgerPath, foreignConfigs: ctx.foreignConfigs };
}

export function matrixPlanText(matrix, group, opts) {
  const rows = opts.stage ? stageRows(matrix.rows, opts.stage) : group ? executionOrder(matrix.rows, group) : matrix.rows;
  const total = (pick) => rows.reduce((n, row) => n + pick(row), 0);
  const lines = ['드라이런: 아무 요청도 보내지 않았다. --yes와 승인 문구가 있어야 보낸다.',
    `- 행렬 ${basename(opts.matrix)} ${group ? `묶음 ${group}` : '전체'}: ${rows.length}줄, 최대 ${total((r) => r.costUnits)}, 거절이 과금 전이면 최소 ${total((r) => r.costMin)}`,
    `- 실행 기록: ${ledgerPathFor(opts)} (영수증이 있는 줄은 다시 시작해도 건너뛴다)`];
  if (group) for (const row of rows) lines.push(`    ${row.id}${row.probe ? ' [탐색 서버]' : ''}: ${row.label}`);
  return lines.join('\n');
}

// The review page is a convenience over verdicts.jsonl: when it cannot be written, the summary and the stop message of the run still reach the person.
async function reviewLine(matrix, opts) {
  try {
    return `확인 페이지: ${await writeReview({ matrix, outDir: matrixDir(opts), fixturesDir: fixturesDirFor(opts), date: matrix.date })}`;
  } catch (error) {
    return `확인 페이지를 만들지 못했다(실행 결과와는 무관): ${String(error?.message ?? error)}`;
  }
}

const hasToolOnPath = (name) => spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0;

export async function matrixMain(opts) {
  const matrix = JSON.parse(await readFile(opts.matrix, 'utf8'));
  if (!opts.yes) {
    console.log(matrixPlanText(matrix, opts.group, opts));
    return 0;
  }
  const run = validateMatrixRun(opts, matrix);
  console.log(`실행 기록: ${ledgerPathFor(opts)} (한 번에 하나만 돌린다. 다른 곳에서 복사한 행렬이나 --out으로는 이어 쓰지 못한다)`);
  const judge = createFileJudge({ outDir: matrixDir(opts) });
  let result;
  try {
    result = await runMatrix({ matrix, ...run, requireLiveServer: true, ledgerPath: ledgerPathFor(opts), fixturesDir: fixturesDirFor(opts), supersede: opts.supersede, abandon: opts.abandon, acceptK: opts.acceptK, hasTool: hasToolOnPath, judge });
  } catch (error) {
    console.log(await reviewLine(matrix, opts)); // what was judged before the failure is still worth looking at
    throw error;
  }
  console.log(JSON.stringify({ group: result.group, sent: result.sent.length, skipped: Object.keys(result.skipped).length, spent: result.spent, limit: result.limit, stopped: result.stopped, ledger: result.ledgerPath }));
  for (const entry of result.foreignConfigs) console.log(`다른 서버(${entry.origin ?? '출처 없음'})에서 바꾼 설정이 복원되지 않았다(${entry.rowId}). 그 서버로 다시 실행하면 먼저 되돌린다.`);
  if (result.stopped) console.log(STOP_MESSAGES[result.stopped.reason] ?? `중단: ${result.stopped.reason}`);
  console.log(await reviewLine(matrix, opts));
  return result.stopped ? 2 : 0;
}
