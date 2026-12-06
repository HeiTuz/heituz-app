import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock, Ledger, readLedger } from './matrixLedger.mjs';

export const WORKFLOW_APPROVAL = '워크플로 이미지 8장 생성 테스트 승인';
export const WORKFLOW_MPW = { engine: 'codex', model: 'gpt-6.1-sol' };

export function checkWorkflowPlan(plan) {
  const images = plan.steps?.filter(step => step.nodeType === 'image.generate') ?? [];
  if (images.length !== 8 || plan.summary?.estimate?.byUnit?.images !== 8) throw Error('WORKFLOW_EIGHT_COUNT_MISMATCH');
  if (images.some(step => step.lane?.provider !== 'grok' || step.lane.model !== 'grok-imagine-image-2.0' || step.disposition !== 'run')) throw Error('WORKFLOW_EIGHT_LANE_MISMATCH');
  const extra = plan.steps?.filter(step => step.nodeType !== 'image.generate') ?? [];
  if (extra.length !== 1 || extra[0].nodeType !== 'mpw.enhance') throw Error('WORKFLOW_EIGHT_EXTRA_STEPS');
  if (extra[0].lane?.provider !== `mpw:${WORKFLOW_MPW.engine}` || extra[0].lane.model !== WORKFLOW_MPW.model) throw Error('WORKFLOW_EIGHT_MPW_MISMATCH');
  if (!plan.planHash) throw Error('WORKFLOW_EIGHT_PLAN_HASH_MISSING');
}

async function json(fetchImpl, origin, path, body) {
  const response = await fetchImpl(origin + path, { ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(`WORKFLOW_HTTP_${response.status}`), { status: response.status, detail: data });
  return data;
}

async function preflight(fetchImpl, origin, sessionId, target) {
  const health = await json(fetchImpl, origin, '/api/health');
  if (health.app !== 'imggen2' || !health.liveCheck || health.probe || health.runtime?.oauth?.mode !== 'native') throw Error('WORKFLOW_LIVE_SERVER_REQUIRED');
  const auth = await json(fetchImpl, origin, '/api/grok/status');
  // A stored session is not enough: the live probe must answer, or the MPW text call would be spent before every image fails.
  if (!auth.auth?.loggedIn || auth.status !== 'ready') throw Error('WORKFLOW_LOGIN_REQUIRED');
  const { session } = await json(fetchImpl, origin, `/api/sessions/${encodeURIComponent(sessionId)}`);
  const node = session?.nodes.find(item => item.id === target);
  if (node?.data?.n !== 8 || node.data.provider !== 'grok' || node.data.model !== 'grok-imagine-image-2.0') throw Error('WORKFLOW_NODE_SETTINGS_MISMATCH');
  const mpw = session.nodes.find(item => item.data?.nodeType === 'mpw');
  if (mpw?.data?.mpwEngine !== WORKFLOW_MPW.engine || mpw.data.mpwModel !== WORKFLOW_MPW.model) throw Error('WORKFLOW_MPW_SETTINGS_MISMATCH');
  return session;
}

async function follow(fetchImpl, origin, requestId, ledger, wait) {
  const deadline = Date.now() + 30 * 60_000;
  let previous = '', run = null;
  while (Date.now() < deadline) {
    const answer = await json(fetchImpl, origin, `/api/runs?requestId=${encodeURIComponent(requestId)}`);
    run = answer.runs?.find(item => item.requestId === requestId) ?? null;
    if (run) {
      const summary = JSON.stringify(run.steps.map(step => [step.stepId, step.state]));
      if (summary !== previous) { await ledger.append({ type: 'progress', requestId, run }); previous = summary; }
      if (run.steps.some(step => ['failed', 'unknown'].includes(step.state)) || ['succeeded', 'failed', 'canceled', 'unknown', 'blocked_unknown'].includes(run.state)) return run;
    }
    await wait();
  }
  throw Object.assign(Error('WORKFLOW_TRACKING_UNKNOWN'), { runId: run?.runId });
}

async function saveResults(fetchImpl, origin, outDir, run) {
  const files = [];
  for (const step of run.steps.filter(item => item.nodeType === 'image.generate' && item.state === 'succeeded')) {
    const result = step.attempts.at(-1)?.result;
    if (!result?.filename || !/^[\w.-]+$/.test(result.filename)) throw Error('WORKFLOW_RESULT_NAME_INVALID');
    const response = await fetchImpl(`${origin}/generated/${encodeURIComponent(result.filename)}`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`WORKFLOW_DOWNLOAD_${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer()), path = join(outDir, 'results', result.filename);
    await writeFile(path, bytes);
    files.push({ path, nodeId: result.nodeId, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), width: result.width, height: result.height });
  }
  return files;
}

export async function runWorkflowEight({ server, sessionId, target, outDir, approval, yes, resume = false, fetchImpl = fetch, wait = () => new Promise(resolve => setTimeout(resolve, 1000)) }) {
  const origin = new URL(server).origin;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) throw Error('WORKFLOW_LOOPBACK_REQUIRED');
  if (!yes || approval !== WORKFLOW_APPROVAL) throw Error('WORKFLOW_APPROVAL_REQUIRED');
  const ledgerPath = join(outDir, 'receipt.jsonl'), release = await acquireLock(ledgerPath);
  await mkdir(join(outDir, 'results'), { recursive: true });
  const ledger = new Ledger(ledgerPath, await readLedger(ledgerPath));
  let runId = null, requestId = null;
  try {
    const records = await readLedger(ledgerPath), prior = records.find(item => item.type === 'execution-intent');
    if (prior && (!resume || prior.sessionId !== sessionId || prior.target !== target || prior.origin !== origin)) throw Error('WORKFLOW_ALREADY_SUBMITTED_NO_REPLAY');
    if (!prior && resume) throw Error('WORKFLOW_NO_RECEIPT');
    requestId = prior?.requestId ?? `workflow-eight-${randomUUID()}`;
    if (!prior) {
      const session = await preflight(fetchImpl, origin, sessionId, target);
      const submission = { sessionId, graphVersion: session.graphVersion, targets: [target], mode: 'upstream', requestId, reuse: 'never', upstreamReuse: 'never', settings: { quality: 'low', webSearchEnabled: false, mpw: { engine: WORKFLOW_MPW.engine, models: { [WORKFLOW_MPW.engine]: WORKFLOW_MPW.model } } } };
      const plan = await json(fetchImpl, origin, '/api/runs', { ...submission, dryRun: true });
      checkWorkflowPlan(plan);
      await ledger.append({ type: 'execution-intent', requestId, origin, sessionId, target, maxImages: 8, plan });
      const submitted = await json(fetchImpl, origin, '/api/runs', { ...submission, expectedPlanHash: plan.planHash });
      runId = submitted.runId;
      await ledger.append({ type: 'submitted', requestId, submitted });
    }
    const run = await follow(fetchImpl, origin, requestId, ledger, wait);
    runId = run.runId;
    if (run.state !== 'succeeded') await json(fetchImpl, origin, `/api/runs/${encodeURIComponent(runId)}/cancel`, {});
    const files = await saveResults(fetchImpl, origin, outDir, run);
    await ledger.append({ type: 'result', requestId, run, files });
    return { state: run.state, requestId, runId, saved: files.length, files };
  } catch (error) {
    if (!runId && requestId) runId = (await json(fetchImpl, origin, `/api/runs?requestId=${encodeURIComponent(requestId)}`).catch(() => null))?.runs?.[0]?.runId ?? null;
    await ledger.append({ type: 'stop', reason: error.message, status: error.status ?? null, detail: error.detail ?? null, runId });
    if (runId) await json(fetchImpl, origin, `/api/runs/${encodeURIComponent(runId)}/cancel`, {}).catch(() => {});
    throw error;
  } finally { await release(); }
}
