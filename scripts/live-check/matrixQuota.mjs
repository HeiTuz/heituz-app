import { getJson } from './matrixServer.mjs';

export async function quotaSnapshot(ctx, row, phase) {
  if (!ctx.requireLiveServer || !['A16', 'A17'].includes(row.id)) return null;
  let result;
  try { result = await getJson(ctx.fetchImpl, `${ctx.origin}/api/quota?provider=codex`); }
  catch { result = { ok: false, status: null, body: null }; }
  const quota = result.body?.codex;
  const httpStatus = quota?.upstreamHttpStatus ?? result.status;
  const snapshot = { type: 'quota', rowId: row.id, phase, httpStatus,
    available: result.ok && quota?.error !== true && quota?.authenticated !== false,
    windows: Array.isArray(quota?.windows) ? quota.windows.map(({ label, percent, resetsAt }) => ({ label, percent, resetsAt })) : [] };
  await ctx.ledger.append(snapshot);
  return { ...snapshot, stop: [401, 403].includes(httpStatus) || quota?.authenticated === false ? 'auth' : httpStatus === 429 ? 'rate-limit' : null };
}

export function quotaDelta(before, after) {
  if (!before?.available || !after?.available) return null;
  return after.windows.map(window => {
    const previous = before.windows.find(item => item.label === window.label && item.resetsAt === window.resetsAt);
    return { label: window.label, usedPercentBefore: previous?.percent ?? null, usedPercentAfter: window.percent,
      deltaPercentagePoints: previous ? window.percent - previous.percent : null, resetsAt: window.resetsAt };
  });
}
