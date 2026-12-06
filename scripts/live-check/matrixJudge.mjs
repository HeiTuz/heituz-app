// Automatic judge of the live matrix: for a finished job it downloads the result
// files, measures them (sharp for images, ffprobe for videos), applies the rules of 2절 and returns verdict words to the executor.
// Every judged row also leaves a line in verdicts.jsonl and its files under results/. A row whose files cannot be judged stays
// "judge-pending" (its dependents wait) instead of being decided on a guess. No human judgment enters a gate (2.3).
import { join, relative, sep } from 'node:path';
import { tileHue } from './makeFixtures.mjs';
import { CALIBRATION_ROWS, calibrate, laneOf, requestedSide } from './matrixGrade.mjs';
import { analyzeImage } from './matrixImage.mjs';
import { fetchResultFiles, resultNames } from './matrixFiles.mjs';
import { IMAGE_HANDLERS, gate, recordMeasures } from './matrixJudgeMethods.mjs';
import { defaultJudge } from './matrixOutcome.mjs';
import { VerdictStore } from './matrixVerdicts.mjs';
import { grabFrame, judgeVideo, probeVideoFile } from './matrixVideoProbe.mjs';

const NEEDS_FILES = new Set(['pixel', 'signature', 'alpha', 'red', 'region', 'video', 'audioStream']);
const isVideoRow = (row) => row.endpoint === '/api/video/generate';
const posix = (path) => path.split(sep).join('/');

/** Verdict words of the gates: all measured gates pass -> pass; one fails -> fail; something the server did not report -> accepted-only (never a pass). */
export function wordsOf(call) {
  const states = call.gates.map((entry) => entry.state).filter((state) => state !== 'note');
  const words = [...call.extra];
  if (states.includes('fail')) return [...words, 'fail'];
  if (states.length && states.every((state) => state === 'pass')) words.push('pass');
  if (states.includes('unobserved')) words.push('accepted-only');
  return words;
}

const tileHuesOf = (row) => (row.fixtures ?? []).map((name) => /^tile-(\d+)/.exec(name)).filter(Boolean).map((match) => tileHue(Number(match[1])));

async function frameBins(call, env, info) {
  const tileHues = tileHuesOf(call.row);
  if (!tileHues.length || !info.duration) return;
  try {
    call.frameBins = (await analyzeImage(await env.grabFrame(call.files[0].path, info.duration / 2), { tileHues })).colorBins;
  } catch (error) {
    call.measures.frameError = String(error?.message ?? error); // reference-only data: recorded, never a gate
  }
}

async function videoGates(call, env) {
  const methods = call.row.judge.methods;
  const info = await env.probeVideo(call.files[0].path);
  call.measures.video = info;
  const verdict = judgeVideo(call.expect, info);
  for (const word of verdict.words) call.extra.add(word);
  if (methods.includes('video')) gate(call, 'video', verdict.ok ? 'pass' : 'open');
  if (methods.includes('audioStream')) {
    gate(call, 'audioStream', info.hasAudio ? 'pass' : 'open');
    if (!info.hasAudio) call.extra.add('no-audio-stream');
  }
  await frameBins(call, env, info);
}

// k is measured by A5 (GPT) and B5 (Grok) and fixed for the rows after them; a move over 3% stops the run (the executor reads `k-drift`).
function calibrationOf(call) {
  const lane = CALIBRATION_ROWS[call.row.id];
  const nominal = requestedSide(call.row);
  const image = call.images[0];
  if (!lane || !nominal || !image) return null;
  const result = calibrate(lane, Math.sqrt(image.width * image.height), nominal);
  if (call.store.fixedBaselines.has(lane)) return { ...result, drifted: false, recordOnly: true, baselineFixed: true };
  if (result.drifted) call.extra.add('k-drift');
  return result;
}

async function judgeCall(env, ctx) {
  const { row, follow } = ctx;
  const meta = follow?.job?.meta ?? {};
  const lane = laneOf(row);
  const call = {
    row, meta, lane, expect: row.judge.expect ?? {}, k: env.store.kOf(lane), store: env.store, fixturesDir: ctx.fixturesDir, durationMs: follow?.job?.durationMs,
    gates: [], extra: new Set(), measures: {}, files: [], images: [], frameBins: null,
  };
  const methods = row.judge.methods;
  call.files = await fetchResultFiles({ fetchImpl: ctx.fetchImpl, origin: ctx.origin, names: resultNames(meta), dir: env.resultsDir, rowId: row.id });
  if (!call.files.length && methods.some((method) => NEEDS_FILES.has(method))) throw Error('LIVE_CHECK_RESULT_FILES_MISSING');
  if (isVideoRow(row)) { if (methods.some((method) => method === 'video' || method === 'audioStream')) await videoGates(call, env); } // a refusal-only row (C16) needs no probe
  else call.images = await Promise.all(call.files.map((file) => analyzeImage(file.bytes, { tileHues: tileHuesOf(row) })));
  for (const method of methods) await IMAGE_HANDLERS[method]?.(call);
  recordMeasures(call);
  call.calibration = calibrationOf(call);
  return call;
}

const recordOf = (env, ctx, words, call, error) => ({
  rowId: ctx.row.id, group: ctx.row.group, requestId: ctx.requestId, outcome: ctx.cls.outcome, verdicts: words, methods: ctx.row.judge.methods,
  ...(call ? {
    measures: call.measures, gates: call.gates,
    files: call.files.map((file) => ({ name: file.name, saved: posix(relative(env.outDir, file.path)), bytes: file.bytes.length })),
    ...(call.calibration ? { calibration: call.calibration } : {}),
  } : { error }),
});

/**
 * @param {{ outDir: string, probeVideo?: (path: string) => Promise<object>, grabFrame?: (path: string, second: number) => Promise<Buffer> }} options
 *   outDir holds verdicts.jsonl and results/ (the run folder of the ledger)
 * @returns the `judge` function the executor takes (ctx: row, cls, follow, requestId, origin, fetchImpl, fixturesDir)
 */
export function createFileJudge({ outDir, probeVideo = probeVideoFile, grabFrame: grab = grabFrame }) {
  const env = { outDir, resultsDir: join(outDir, 'results'), probeVideo, grabFrame: grab, store: null };
  const open = async () => (env.store ??= await VerdictStore.open(join(outDir, 'verdicts.jsonl')));
  async function judge(ctx) {
    if (ctx.cls.outcome !== 'accepted') return [];
    const simple = defaultJudge(ctx); // rows decided from the job alone keep the executor's own words
    if (!simple.includes('judge-pending')) return simple;
    // The row is already paid for when we get here: nothing of the judge's own files may keep the executor from writing its `result` line.
    try {
      await open();
    } catch {
      return ['judge-pending'];
    }
    try {
      const call = await judgeCall(env, ctx);
      const words = wordsOf(call);
      await env.store.append(recordOf(env, ctx, words, call));
      return words;
    } catch (error) {
      // Not judged: the cause is on the verdict line and the row stays pending, so nothing downstream is decided on a guess.
      const deferred = error?.code === 'LIVE_CHECK_TOOL_MISSING' && isVideoRow(ctx.row);
      const words = deferred ? ['judge-pending', 'video-judge-deferred'] : ['judge-pending'];
      try {
        await env.store.append(recordOf(env, ctx, words, null, String(error?.message ?? error)));
      } catch { /* the verdict file cannot be written; the ledger line still carries judge-pending */ }
      return words;
    }
  }
  /**
   * Called by the executor before anything is sent: a verdicts.jsonl that cannot be read stops the run at no cost, and a drifted k
   * (2.2) that nobody has accepted keeps stopping every start. `acceptK` names the lane whose measured k a person accepted.
   * @returns the drifted calibrations still unaccepted
   */
  judge.prepare = async ({ acceptK = null } = {}) => {
    const store = await open();
    if (acceptK) await store.acknowledgeK(acceptK);
    return store.unacknowledgedDrift();
  };
  return judge;
}
