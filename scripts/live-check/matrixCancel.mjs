import { getJson } from './matrixServer.mjs';

async function cancelOnce(ctx, row, requestId, job) {
  await ctx.ledger.append({ type: 'cancel', phase: 'intent', rowId: row.id, requestId,
    observed: { phase: job.phase, upstreamHttpStatus: job.meta?.upstreamHttpStatus, partialImageIndexes: job.meta?.partialImageIndexes ?? [] } });
  const response = await ctx.fetchImpl(`${ctx.origin}/api/inflight/${encodeURIComponent(requestId)}`, { method: 'DELETE' });
  const body = await response.json();
  const cancel = body.cancel;
  await ctx.ledger.append({ type: 'cancel', phase: 'result', rowId: row.id, requestId, httpStatus: response.status,
    outcome: cancel?.outcome ?? null, settled: cancel?.settled ?? false });
  if (!response.ok || cancel?.outcome === 'unknown') return { terminal: false, error: 'cancel-outcome-unknown' };
  return readCanceledResult(ctx, requestId, job);
}

async function readCanceledResult(ctx, requestId, job) {
  const response = await getJson(ctx.fetchImpl, `${ctx.origin}/api/runs?requestId=${encodeURIComponent(requestId)}`);
  const runs = response.body?.runs ?? [];
  const attempts = runs.flatMap(run => run.steps ?? []).flatMap(step => step.attempts ?? []);
  const filenames = [...new Set(attempts.filter(attempt => attempt.state === 'succeeded')
    .flatMap(attempt => attempt.results ?? (attempt.result ? [attempt.result] : [])).map(result => result.filename).filter(Boolean))];
  if (!response.ok || attempts.some(attempt => attempt.state === 'unknown')) return { terminal: false, error: 'cancel-outcome-unknown' };
  if (!filenames.length) return { terminal: false, error: 'cancel-result-not-confirmed' };
  const terminal = await getJson(ctx.fetchImpl, `${ctx.origin}/api/inflight?includeTerminal=1`);
  const actual = terminal.body?.terminalJobs?.find(item => item.requestId === requestId);
  return { terminal: true, job: { ...job, ...actual, status: 'completed', meta: { ...job.meta, ...actual?.meta, filenames, imageCount: filenames.length, canceledDuringResponse: true } } };
}

export async function followAndCancel(ctx, row, requestId, attempts) {
  try {
    for (let i = 0; i < attempts; i += 1) {
      const response = await getJson(ctx.fetchImpl, `${ctx.origin}/api/inflight?includeTerminal=1`);
      if (!response.ok) return { terminal: false, error: 'cancel-observation-failed' };
      const terminal = response.body?.terminalJobs?.find(job => job.requestId === requestId);
      if (terminal) return { terminal: true, job: { ...terminal, meta: { ...terminal.meta, cancelWindowMissed: true } } };
      const active = response.body?.jobs?.find(job => job.requestId === requestId);
      const meta = active?.meta;
      if (meta?.upstreamResponsePhase === 'render' && meta?.upstreamHttpStatus === 200) return await cancelOnce(ctx, row, requestId, active);
      await ctx.wait();
    }
    return { terminal: false, error: 'cancel-window-not-observed' };
  } catch (error) { return { terminal: false, error: String(error?.message ?? error) }; }
}
