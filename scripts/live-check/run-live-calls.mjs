#!/usr/bin/env node
// Track E live-call bundle. Dry run by default.
//   node scripts/live-check/run-live-calls.mjs                     # prints the plan, sends nothing
//   node scripts/live-check/run-live-calls.mjs --yes --server http://127.0.0.1:<port> --step chatgpt-1 \
//     --approval "내 계정 사용량 비용 승인" [--ref image.png] [--supersede <attemptId>] [--out output/live-check]
//   node scripts/live-check/run-live-calls.mjs --matrix scripts/live-check/matrix-20261014.json --group A   # matrix plan, sends nothing
//   node scripts/live-check/run-live-calls.mjs --matrix <file> --group A --yes --server http://127.0.0.1:<port> \
//     --approval "내 계정 사용량 비용 승인" --max-images <n> [--max-videos <n>] [--supersede <attemptId>|--abandon <attemptId>] [--fixtures <dir>]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { followJob, parseArgs, planText, submitOnce, validateRun } from './liveCalls.mjs';

const opts = parseArgs(process.argv.slice(2));
if (opts.matrix) {
  // Matrix mode: the ordered executor of the live matrix (--matrix <file> --group <A|B|...>).
  const { matrixMain } = await import('./matrixRun.mjs');
  process.exit(await matrixMain(opts));
}
if (!opts.yes) {
  console.log(planText());
  process.exit(0);
}
const { step, origin } = validateRun(opts);
const references = opts.ref
  ? [`data:image/${extname(opts.ref).slice(1).replace('jpg', 'jpeg')};base64,${(await readFile(opts.ref)).toString('base64')}`]
  : undefined;
const startedAt = new Date().toISOString();
const submission = await submitOnce({ fetchImpl: fetch, origin, step, references, supersede: opts.supersede ?? undefined });
const follow = submission.outcome === 'accepted'
  ? await followJob({ fetchImpl: fetch, origin, requestId: submission.requestId, wait: () => delay(2000) })
  : null;
const receipt = { step: step.id, startedAt, finishedAt: new Date().toISOString(), body: { ...step.body, prompt: '<LIVE_PROMPT>' }, supersede: opts.supersede,
  submission, follow, observe: step.observe, resent: false };
await mkdir(opts.out, { recursive: true });
const path = join(opts.out, `${step.id}-${startedAt.replace(/[:.]/g, '')}.json`);
await writeFile(path, JSON.stringify(receipt, null, 2));
console.log(JSON.stringify({ step: step.id, outcome: submission.outcome, httpStatus: submission.httpStatus, terminal: follow?.terminal ?? null, receipt: path }));
if (submission.outcome === 'unknown' || (follow && !follow.terminal)) {
  console.log('결과가 확인되지 않았다. 같은 단계를 다시 실행하지 말고 앱의 기록·사용량을 먼저 확인한다.');
}
