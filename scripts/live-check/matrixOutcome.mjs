// What a sent row came to: counted units, verdict words,
// and whether the run has to stop. Pure: the POST answer and the followed job go in, a classification comes out.
import { unitOf } from './matrixPlan.mjs';

// A refusal before billing is a 4xx a few seconds in; anything slower or later was probably rendered (2.4).
export const REFUSAL_MAX_MS = 20000;
const SUCCESS = new Set(['completed', 'succeeded', 'done']);
export const isSuccess = (job) => SUCCESS.has(job?.status);
const WKE = /\[WKE=[^\]]*\]/;

const textOf = (...parts) => parts.map((part) => (part === undefined ? '' : JSON.stringify(part))).join(' ');

/** First value stored under `key` anywhere in a JSON-like tree, depth first. */
export function findField(tree, key) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (key in tree) return tree[key];
  for (const value of Object.values(tree)) {
    const found = findField(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function attemptIdOf(submission, job) {
  const sources = [submission.response, submission.response?.details, job?.meta, job?.meta?.doubt];
  for (const source of sources) {
    if (typeof source?.attemptId === 'string') return source.attemptId;
  }
  return null;
}

// The video receipt (matrixVideo.mjs) already merged the job's meta with the saved result; a bare job still answers from its meta.
// A swap shows as a modelFallback value, or as two different model names even when modelFallback is missing or null (7.2).
const modelsSwapped = (job, video) => {
  const requested = video ? video.requestedModel : findField(job?.meta, 'requestedModel');
  const effective = video ? video.effectiveModel : findField(job?.meta, 'effectiveModel');
  return typeof requested === 'string' && typeof effective === 'string' && requested !== effective;
};
const modelFallbackOf = (job, video) => {
  const value = video ? video.modelFallback : findField(job?.meta, 'modelFallback');
  return (Boolean(value) && value !== 'false') || modelsSwapped(job, video);
};

function stopFor(httpStatus) {
  if (httpStatus === 401 || httpStatus === 403) return 'auth';
  return httpStatus === 429 ? 'rate-limit' : null;
}

const isTimeout = (job) => /TIMEOUT|TIMED_OUT/i.test(job.errorCode ?? '') && job.errorCode !== 'JOB_TRACKING_TIMEOUT';

function preBilling(job) {
  const http = job.httpStatus ?? 0;
  const ticked = findField(job.meta, 'cost_in_usd_ticks') !== undefined;
  return http >= 400 && http < 500 && job.phase !== 'download' && !ticked && (job.durationMs ?? 0) <= REFUSAL_MAX_MS;
}

function classifyFailedJob(row, job, units) {
  const stop = stopFor(job.meta?.upstreamHttpStatus) ?? stopFor(job.httpStatus);
  if (stop) return { outcome: 'refused', words: ['refused', stop], counted: units, stop };
  if (isTimeout(job) && row.timeoutCountsAsFailure) {
    return { outcome: 'timeout', words: ['timeout', 'post-billing-failure'], counted: units, stop: null, timeoutScope: row.timeoutCountsAsFailure };
  }
  const http = job.httpStatus ?? 0;
  if (job.status !== 'error' || http === 0 || http >= 500 || isTimeout(job) || job.errorCode === 'JOB_TRACKING_TIMEOUT') {
    return { outcome: 'unknown', words: ['unknown'], counted: units, stop: 'unknown' };
  }
  return preBilling(job)
    ? { outcome: 'refused', words: ['refused'], counted: units, stop: null }
    : { outcome: 'failed', words: ['post-billing-failure'], counted: units, stop: null };
}

// cancelOnFallback of the C rows has no consumer: the swap is only seen after the video is finished and billed, so the stop below is the only protection.
function classifyJob(row, job, units, video) {
  const isVideo = row.endpoint === '/api/video/generate';
  const done = isSuccess(job);
  const base = done ? { outcome: 'accepted', words: ['accepted'], counted: units, stop: null } : classifyFailedJob(row, job, units);
  // A swap counts two and ends the run whether the video finished or failed after billing; a failed job shows it only when its meta carries the field.
  if (isVideo && modelFallbackOf(job, video)) return { ...base, words: [...base.words, 'model-fallback'], counted: units * 2, stop: 'model-fallback' };
  // A finished video whose model fields could not be read is not proof of "no fallback": the run stops so the next video is not billed blind.
  if (isVideo && done && video?.source === 'none') return { ...base, words: [...base.words, 'model-unverified'], stop: 'model-unverified' };
  return base;
}

function classifyGuard(row, submission, job) {
  const expect = row.judge?.expect ?? {};
  const code = submission.response?.code ?? submission.response?.error?.code;
  const stop = stopFor(submission.httpStatus);
  if (stop) return { outcome: 'refused', words: ['refused', stop], counted: 0, stop };
  const commonRefGuard = row.id === 'P0-3' && row.body?.provider === 'grok' && expect.code === 'GROK_REF_TOO_MANY' && code === 'REF_TOO_MANY';
  const held = submission.outcome === 'refused' && submission.httpStatus === expect.status && (!expect.code || code === expect.code || commonRefGuard);
  if (held && !job?.meta?.upstreamReached) return { outcome: 'refused', words: ['refused', 'pass'], counted: 0, stop: null };
  // Anything else means the guard did not answer: the request may have gone upstream, so the leak is paid for and the run stops (7.2).
  const unknown = submission.outcome === 'unknown';
  return { outcome: unknown ? 'unknown' : 'leaked', words: unknown ? ['unknown'] : ['fail'], counted: row.costIfGuardFails?.n ?? 1, stop: unknown ? 'unknown' : 'guard-leak' };
}

/** The POST header, or what the job's meta says when the 429 happened inside the job (the server may not record it: then null). */
function retryAfterOf(submission, job) {
  const fromMeta = findField(job?.meta, 'retryAfter') ?? findField(job?.meta, 'retry_after') ?? (typeof job?.meta?.retryAfterMs === 'number' ? job.meta.retryAfterMs / 1000 : undefined);
  return submission.retryAfter ?? (fromMeta === undefined || fromMeta === null ? null : String(fromMeta));
}

/**
 * @returns {{ outcome: string, words: string[], counted: number, stop: string|null, timeoutScope?: string,
 *   attemptId: string|null, wke: string|null, httpStatus: number|null, retryAfter: string|null }}
 */
export function classify(row, submission, follow) {
  const units = row.costUnits;
  const job = follow?.job;
  let core;
  if (row.guard) core = classifyGuard(row, submission, job);
  else if (submission.outcome === 'unknown') core = { outcome: 'unknown', words: ['unknown'], counted: units, stop: 'unknown' };
  else if (submission.outcome === 'refused') {
    // An app refusal never reached the upstream, so it costs nothing; 401·403·429 still end the run.
    const stop = stopFor(submission.httpStatus);
    core = { outcome: 'refused', words: stop ? ['refused', stop] : ['refused'], counted: 0, stop };
  } else if (!follow?.terminal) core = { outcome: 'unknown', words: ['unknown'], counted: units, stop: 'unknown' };
  else core = classifyJob(row, job, units, follow.video);
  return {
    ...core,
    attemptId: attemptIdOf(submission, job),
    wke: WKE.exec(textOf(submission.response, job))?.[0] ?? null,
    httpStatus: job?.meta?.upstreamHttpStatus ?? job?.httpStatus ?? submission.httpStatus,
    retryAfter: retryAfterOf(submission, job),
  };
}

/** Units a classification charges, keyed by the row's unit; a pass on a guard row charges nothing. */
export const chargeOf = (row, cls) => (cls.counted > 0 ? { [unitOf(row)]: cls.counted } : {});

/**
 * Verdict words this executor can give without opening result files (the judge of 9절 4번 adds the rest).
 * A row whose methods all need files is left "judge-pending" so nothing downstream is decided on a guess.
 */
const SELF_JUDGED = new Set(['accepted', 'recorded', 'count', 'usage', 'elapsed', 'colorBins', 'bytes', 'ticks', 'saved']);

export function defaultJudge({ row, cls, follow }) {
  if (cls.outcome !== 'accepted') return [];
  const methods = row.judge?.methods ?? [];
  if (!methods.every((method) => SELF_JUDGED.has(method))) return ['judge-pending'];
  if (!methods.includes('count')) return ['pass'];
  const meta = follow?.job?.meta ?? {};
  const count = Array.isArray(meta.filenames) ? meta.filenames.length : meta.imageCount;
  return count === row.judge.expect?.count ? ['pass'] : ['fail'];
}
