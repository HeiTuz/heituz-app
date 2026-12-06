import { fileURLToPath } from 'node:url';
import { runWorkflowEight } from './workflowEight.mjs';

const args = process.argv.slice(2), value = flag => { const at = args.indexOf(flag); return at < 0 ? null : args[at + 1]; };
const sessionId = value('--session'), target = value('--target');
if (!sessionId || !target) throw Error('WORKFLOW_SESSION_AND_TARGET_REQUIRED');
// A separately approved retry gets its own receipt folder; the earlier receipt stays untouched and still blocks replay.
const retry = value('--retry');
if (retry !== null && !/^[a-z0-9-]{1,40}$/.test(retry)) throw Error('WORKFLOW_RETRY_LABEL_INVALID');
const base = new URL('../../output/live-check/workflow-eight-20261015/', import.meta.url);
const result = await runWorkflowEight({ server: value('--server') ?? 'http://127.0.0.1:34590', sessionId, target,
  outDir: fileURLToPath(retry ? new URL(`retry-${retry}`, base) : base), approval: value('--approval'), yes: args.includes('--yes'), resume: args.includes('--resume') });
console.log(JSON.stringify(result));
if (result.state !== 'succeeded' || result.saved !== 8) process.exitCode = 2;
