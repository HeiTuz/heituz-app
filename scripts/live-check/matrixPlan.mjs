// Pure decisions of the live matrix executor: which row is next, and whether it is sent, skipped or already done.
// Reads the ledger and the probe server's self-description, never the network.
import { isUnresolved } from './matrixLedger.mjs';

// Groups that draw on one approved maximum together (7.1 step 1): P0·A·B images, C videos, D images after the merge, E keyed images.
export const GROUP_SCOPE = { P0: 'main', A: 'main', B: 'main', C: 'video', D: 'merge', E: 'key' };

export const scopeGroups = (group) => Object.keys(GROUP_SCOPE).filter((g) => GROUP_SCOPE[g] === GROUP_SCOPE[group]);

/** Rows of the group in the order they run: rows the installed app can take first, probe-server rows after (7.1 steps 8~9). Document order inside each half. */
export function executionOrder(rows, group) {
  const mine = rows.filter((row) => row.group === group);
  return [...mine.filter((row) => !row.probe), ...mine.filter((row) => row.probe)];
}

/** The unit a row spends: guard rows spend what a broken guard would cost. */
export function unitOf(row) {
  if (row.costUnit === 'video') return 'video';
  if (row.guard && row.costIfGuardFails?.unit === 'video') return 'video';
  return 'image';
}

/** What a send can cost at worst against the approved maximum: a guard row is free only if the guard holds (7.2 "다음 줄의 요청 장수"). */
export const worstCaseUnits = (row) => (row.guard ? (row.costIfGuardFails?.n ?? 1) : row.costUnits);

const wordsOf = (entry) => new Set(entry?.verdicts ?? []);

/** met | unmet | pending | abandoned for one `{ id, verdict[] }` term. Pending means "decide again after the row is settled". */
export function termState(term, ctx) {
  const entry = ctx.ledger.latest.get(term.id);
  if (!entry || entry.phase === 'intent') return 'pending';
  if (entry.status === 'abandoned' || entry.status === 'skipped-after-abandon') return 'abandoned';
  if (entry.phase === 'skip') return entry.final ? 'unmet' : 'pending';
  const words = wordsOf(entry);
  if (words.has('unknown')) return 'pending';
  const hit = term.verdict.some((word) => words.has(word));
  if (!hit && words.has('judge-pending')) return 'pending'; // outcome known, pass/fail not judged yet
  // The server did not report what the judge needs: pass and fail are both unknown, so a term about them cannot be called unmet.
  if (!hit && words.has('accepted-only') && term.verdict.some((word) => word === 'pass' || word === 'fail')) return 'pending';
  return hit ? 'met' : 'unmet';
}

export function evalTerms(kind, terms, ctx) {
  if (terms.length === 0) return 'met';
  const states = terms.map((term) => termState(term, ctx));
  if (kind === 'any') {
    if (states.includes('met')) return 'met';
    return states.includes('pending') ? 'pending' : states.includes('abandoned') ? 'abandoned' : 'unmet';
  }
  if (states.includes('abandoned')) return 'abandoned';
  if (states.includes('unmet')) return 'unmet';
  return states.includes('pending') ? 'pending' : 'met';
}

/** The nearest step above the row in its ladder that the app accepted: its acceptance makes this step redundant (1절 4번). */
export function impliedBy(row, ctx) {
  const ladder = row.ladder ? ctx.ladders?.[row.ladder] : null;
  if (!ladder || ladder.alwaysSend?.includes(row.id)) return null;
  for (let i = ladder.steps.indexOf(row.id) - 1; i >= 0; i -= 1) {
    const words = wordsOf(ctx.ledger.latest.get(ladder.steps[i]));
    if (words.has('accepted') && !words.has('fail')) return ladder.steps[i];
  }
  return null;
}

const skip = (status, final, detail = {}) => ({ action: 'skip', status, final, ...detail });
const termIds = (terms) => terms.map((term) => term.id);

function dependencyDecision(row, ctx) {
  const requires = row.requires ?? [];
  const terms = row.condition ? (row.condition.any ?? row.condition.all) : [];
  const req = evalTerms('all', requires, ctx);
  const cond = evalTerms(row.condition?.any ? 'any' : 'all', terms, ctx);
  const on = termIds([...requires, ...terms]);
  if (req === 'abandoned' || cond === 'abandoned') return skip('skipped-after-abandon', true, { on });
  if (req === 'unmet') return skip('skipped-requires-unmet', true, { on: termIds(requires) });
  if (cond === 'unmet') {
    const by = impliedBy(row, ctx);
    return by ? skip(`implied-by-${by}`, true, { on: [by] }) : skip('skipped-condition-unmet', true, { on: termIds(terms) });
  }
  return req === 'pending' || cond === 'pending' ? skip('skipped-waiting', false, { on }) : null;
}

/** Rows this executor never sends. Final ones are never worth asking again; the others wait for an approval or a feature that may come later. */
function unsupportedSkip(row) {
  if (row.human || row.notGeneration) return skip('skipped-human', true);
  if (row.requiresKey || row.separateApproval) return skip('skipped-needs-separate-approval', false);
  if (row.action && row.action !== 'cancel-midflight') return skip(`skipped-unsupported-action-${row.action}`, false);
  if (!row.endpoint) return skip('skipped-no-endpoint', true);
  return null;
}

/** Skips that depend on the server in front of us: a probe server, the env it was started with, a tool on this machine. Not final. */
function environmentSkip(row, ctx) {
  const gate = ctx.gates?.[row.group];
  if (gate && !ctx.tools.has(gate.requiresTool)) return skip(gate.onMissing, false);
  if (!row.probe) return null;
  const health = ctx.health;
  if (health.probe !== true) return skip('skipped-no-probe', false);
  const env = health.probeEnv ?? {};
  if (Object.entries(row.probeEnv ?? {}).some(([name, value]) => String(env[name]) !== String(value))) return skip('skipped-probe-env-unmet', false);
  const features = health.probeFeatures ?? [];
  if ((row.probeNeeds ?? []).some((need) => !features.includes(need))) return skip(row.onProbeNeedsUnmet ?? 'skipped-probe-incomplete', false);
  return null;
}

export function decideRow(row, ctx) {
  const current = ctx.ledger.latest.get(row.id);
  if (current && isUnresolved(current)) return { action: 'in-doubt', entry: current };
  if (current?.final) return { action: 'done' };
  if (row.reuse) return { action: 'record' };
  const early = unsupportedSkip(row) ?? environmentSkip(row, ctx);
  if (early) return early;
  if (row.timeoutCountsAsFailure && ctx.ledger.timedOut.has(row.timeoutCountsAsFailure)) return skip('skipped-after-timeout', true);
  return dependencyDecision(row, ctx) ?? { action: 'send' };
}
