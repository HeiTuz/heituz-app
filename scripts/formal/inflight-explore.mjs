#!/usr/bin/env node
// Bounded exhaustive exploration of lib/inflight.ts (the job registry).
//
// It drives the REAL module through every reachable order of the actions below for two request ids and
// checks the invariants after each step. States are merged by an observable fingerprint, so the search
// covers every order up to --depth steps without enumerating equivalent prefixes twice. Breadth-first,
// so the first counterexample printed is a shortest one.
//
// Run: scripts/isolated.sh node --import tsx scripts/formal/inflight-explore.mjs [--depth 14] [--target lib/inflight.ts] [--stop-on-first]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const DEPTH = Number(opt("depth", "14"));
const TARGET = resolve(opt("target", "lib/inflight.ts"));
const STOP_FIRST = args.includes("--stop-on-first");
const MAX_REPORT = Number(opt("max-report", "3"));

const dir = mkdtempSync(join(tmpdir(), "imggen2-fv-inflight-"));
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
process.env.IMGGEN2_MAX_PARALLEL = "1"; // cap of 1 makes TOO_MANY_JOBS reachable with two ids

const { getDb, closeDb } = await import("../../lib/db.ts");
const { config } = await import("../../config.ts");
const bus = await import("../../lib/eventBus.ts");

const log = (line) => process.stdout.write(`${line}\n`);
console.log = console.info = console.warn = console.error = () => {};

const IDS = ["A", "B"];
const TTL = config.inflight.ttlMs;
const TERMINAL_TTL = config.inflight.terminalTtlMs;
const CAP = 1;
const realNow = Date.now;
let clock = 0;
Date.now = () => 1_800_000_000_000 + clock;

let generation = 0;
let mod; // the inflight module instance of the current process generation

async function loadModule() {
  generation += 1;
  mod = await import(`${pathToFileURL(TARGET).href}?gen=${generation}`);
}

/** Harness-side memory of what was asked and what the registry promised. Reset on each replay. */
function freshGhost() {
  const per = () => ({ ctl: null, early: false, canceled: false, canceledAt: 0, expired: false, expiredAt: 0, legit: false, startedAt: -1 });
  return { A: per(), B: per(), jumps: 0 };
}
let ghost;

async function resetWorld() {
  clock = 0;
  getDb().prepare("DELETE FROM inflight").run();
  getDb().prepare("DELETE FROM terminal_jobs").run();
  bus._resetForTest();
  await loadModule();
  ghost = freshGhost();
}

const activeIds = () => mod.listJobs().map((j) => j.requestId);
const terminalMap = () => new Map(mod.listTerminalJobs().map((j) => [j.requestId, j]));

function clearVerdict(g) { g.canceled = false; g.expired = false; g.legit = false; }

const ACTIONS = [];
const admit = (id, strict) => {
  const r = mod.startJob({ requestId: id, kind: "node", prompt: "p", meta: {}, ...(strict ? { respectCanceledTombstone: true } : {}) });
  if (r?.ok) { clearVerdict(ghost[id]); ghost[id].startedAt = clock; ghost[id].ctl = null; }
  return r;
};
const finish = (id) => {
  const g = ghost[id];
  if (activeIds().includes(id) && !g.canceled && !g.expired) g.legit = true;
  mod.finishJob(id, { status: "completed", httpStatus: 200 });
};
// A carries the full surface; B only competes for the admission cap.
ACTIONS.push({ name: "startJob(A)", run: () => admit("A", false) });
ACTIONS.push({ name: "startJob(A, respectCanceledTombstone)", run: () => admit("A", true) });
ACTIONS.push({ name: "registerJobAbortController(A)", run: () => {
  const c = new AbortController();
  ghost.A.ctl = c;
  ghost.A.early = !ghost.A.canceled && !ghost.A.expired;
  mod.registerJobAbortController("A", c);
} });
ACTIONS.push({ name: "abortJob(A)", run: () => {
  const wasActive = activeIds().includes("A");
  const r = mod.abortJob("A");
  if (wasActive) { ghost.A.canceled = true; ghost.A.canceledAt = clock; }
  return r;
} });
ACTIONS.push({ name: "finishJob(A, completed)", run: () => finish("A") });
ACTIONS.push({ name: "forgetCanceledTombstone(A)", run: () => {
  mod.forgetCanceledTombstone("A");
  if (ghost.A.canceled && !mod.isJobCanceled("A")) ghost.A.canceled = false;
} });
ACTIONS.push({ name: "startJob(B)", run: () => admit("B", false) });
ACTIONS.push({ name: "abortJob(B)", run: () => {
  const wasActive = activeIds().includes("B");
  const r = mod.abortJob("B");
  if (wasActive) { ghost.B.canceled = true; ghost.B.canceledAt = clock; }
  return r;
} });
ACTIONS.push({ name: "finishJob(B, completed)", run: () => finish("B") });
ACTIONS.push({ name: "jump clock past the inflight TTL", run: () => { clock += TTL + TERMINAL_TTL + 1; ghost.jumps = Math.min(ghost.jumps + 1, 2); } });
ACTIONS.push({ name: "purgeStaleJobs()", run: () => mod.purgeStaleJobs() });
ACTIONS.push({ name: "reapTerminalJobs()", run: () => mod.reapTerminalJobs() });
ACTIONS.push({ name: "process restart (memory lost, SQLite kept)", run: async () => {
  const before = snapshot();
  await loadModule();
  for (const id of IDS) ghost[id].ctl = null;
  return { before };
} });

/** Observable state: what listJobs, listTerminalJobs and the harness-held controllers say. */
function snapshot() {
  const t = terminalMap();
  const out = {};
  for (const id of IDS) {
    const term = t.get(id);
    out[id] = { active: activeIds().includes(id), terminal: term ? `${term.status}/${term.errorCode ?? "-"}` : null };
  }
  return out;
}

function fingerprint() {
  noteExpiries();
  const snap = snapshot();
  const parts = IDS.map((id) => {
    const g = ghost[id], s = snap[id];
    const stale = s.active && clock - g.startedAt > TTL;
    const oldCancel = g.canceled && clock - g.canceledAt >= TERMINAL_TTL;
    const ctl = g.ctl ? (g.ctl.signal.aborted ? "ctl-aborted" : "ctl-live") : "no-ctl";
    return [id, s.active ? "active" : "idle", s.terminal ?? "no-terminal", ctl, g.canceled ? "C" : "-", g.expired ? "E" : "-", g.early ? "early" : "-", g.legit ? "L" : "-", stale ? "stale" : "-", oldCancel ? "oldC" : "-"].join(":");
  });
  return `${parts.join("|")}|jumps=${ghost.jumps}`;
}

const INVARIANTS = [
  ["terminal dominance: a canceled job is never reported as anything else",
    () => IDS.flatMap((id) => {
      const g = ghost[id];
      if (!g.canceled || clock - g.canceledAt >= TERMINAL_TTL) return [];
      const term = terminalMap().get(id);
      if (activeIds().includes(id)) return [`${id}: still listed active after the cancel`];
      if (!term) return [`${id}: the cancel verdict vanished before its retention window ended`];
      return term.status === "canceled" ? [] : [`${id}: terminal status is "${term.status}" after the cancel`];
    })],
  ["expiry dominance: an expired job's record stays a tracking timeout while it is retained",
    () => IDS.flatMap((id) => {
      const g = ghost[id], term = terminalMap().get(id);
      if (!g.expired || !term || clock - g.expiredAt >= TERMINAL_TTL) return [];
      return term.status === "error" && term.errorCode === "JOB_TRACKING_TIMEOUT" ? [] : [`${id}: expired job reported ${term.status}/${term.errorCode ?? "-"}`];
    })],
  ["completed only after an admitted finish: no completed record without a live finishJob",
    () => IDS.flatMap((id) => {
      const term = terminalMap().get(id);
      return term?.status === "completed" && !ghost[id].legit ? [`${id}: completed with no admitted finishJob`] : [];
    })],
  ["abort delivery: a registered controller is aborted once its job is canceled or expired",
    () => IDS.flatMap((id) => {
      const g = ghost[id];
      const held = (g.canceled && clock - g.canceledAt < TERMINAL_TTL) || (g.expired && clock - g.expiredAt < TERMINAL_TTL);
      return g.ctl && (g.canceled || g.expired) && (g.early || held) && !g.ctl.signal.aborted ? [`${id}: controller still live after cancel/expiry`] : [];
    })],
  ["no spurious abort: a controller of a job nobody canceled stays live while the job is active",
    () => IDS.flatMap((id) => {
      const g = ghost[id];
      return g.ctl?.signal.aborted && activeIds().includes(id) && !g.canceled && !g.expired ? [`${id}: active job's controller aborted without a cancel`] : [];
    })],
  ["exclusive state: a request id is never both active and terminal",
    () => { const t = terminalMap(); return activeIds().filter((id) => t.has(id)).map((id) => `${id}: listed both active and terminal`); }],
  ["admission cap: active jobs never exceed maxParallel",
    () => activeIds().length > CAP ? [`${activeIds().length} active jobs, cap ${CAP}`] : []],
];

/** Admission result must follow from the observable state before the call. */
function checkAdmission(action, before, result) {
  const m = /^startJob\((\w)(, respectCanceledTombstone)?\)$/.exec(action);
  if (!m) return [];
  const id = m[1], strict = Boolean(m[2]);
  const activeCount = IDS.filter((x) => before[x].active).length;
  let expected;
  if (before[id].active) expected = "REQUEST_ID_IN_USE";
  else if (strict && before[id].terminal?.startsWith("canceled")) expected = "GENERATION_CANCELED";
  else if (activeCount >= CAP) expected = "TOO_MANY_JOBS";
  else expected = "ok";
  const got = result?.ok ? "ok" : result?.code;
  return got === expected ? [] : [`${action} returned ${got}, expected ${expected}`];
}

function checkRestart(info, after) {
  const bad = [];
  for (const id of IDS) {
    const b = info.before[id], a = after[id];
    if (b.active !== a.active) bad.push(`${id}: active ${b.active} -> ${a.active} across restart`);
    const keepsVerdict = b.terminal && (b.terminal.startsWith("canceled") || b.terminal.includes("JOB_TRACKING_TIMEOUT"));
    if (keepsVerdict && b.terminal !== a.terminal) bad.push(`${id}: verdict ${b.terminal} -> ${a.terminal} across restart`);
  }
  return bad;
}

async function replay(path) {
  await resetWorld();
  for (const idx of path) await ACTIONS[idx].run();
}

/** listJobs/listTerminalJobs purge stale rows themselves, so expiry can happen on any read: note it when first seen. */
function noteExpiries() {
  for (const [id, t] of terminalMap()) if (t.errorCode === "JOB_TRACKING_TIMEOUT" && !ghost[id].expired) { ghost[id].expired = true; ghost[id].expiredAt = clock; }
}

function violations(actionName, result, before) {
  noteExpiries();
  const out = [];
  for (const [name, check] of INVARIANTS) for (const detail of check()) out.push({ invariant: name, detail });
  for (const detail of checkAdmission(actionName, before, result)) out.push({ invariant: "admission result follows from state", detail });
  if (actionName.startsWith("process restart")) for (const detail of checkRestart(result, snapshot())) out.push({ invariant: "restart keeps active jobs and cancel/expiry verdicts", detail });
  return out;
}

const found = new Map();
let explored = 0;
const startedWall = realNow();
await resetWorld();
const seen = new Set([fingerprint()]);
let frontier = [[]];
let reachedDepth = 0;
search: for (let depth = 1; depth <= DEPTH && frontier.length; depth += 1) {
  const next = [];
  for (const path of frontier) {
    for (let a = 0; a < ACTIONS.length; a += 1) {
      await replay(path);
      const before = snapshot();
      let result, threw = null;
      try { result = await ACTIONS[a].run(); } catch (e) { threw = e; }
      explored += 1;
      const bad = threw ? [{ invariant: "no action throws", detail: String(threw?.stack ?? threw).split("\n").slice(0, 3).join(" / ") }] : violations(ACTIONS[a].name, result, before);
      for (const v of bad) {
        const key = `${v.invariant}`;
        if (!found.has(key)) found.set(key, { ...v, trace: [...path, a].map((i) => ACTIONS[i].name) });
      }
      if (found.size >= (STOP_FIRST ? 1 : MAX_REPORT * 4) && bad.length) break search;
      if (bad.length) continue; // do not extend a violating state
      const fp = fingerprint();
      if (seen.has(fp)) continue;
      seen.add(fp);
      next.push([...path, a]);
    }
  }
  reachedDepth = depth;
  frontier = next;
}
Date.now = realNow;
closeDb();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

const seconds = ((realNow() - startedWall) / 1000).toFixed(1);
log(`target: ${TARGET}`);
log(`ids: ${IDS.join(",")}  cap: ${CAP}  actions: ${ACTIONS.length}  depth bound: ${DEPTH}  reached: ${reachedDepth}${frontier.length === 0 ? " (state space exhausted)" : ""}`);
log(`distinct observable states: ${seen.size}  transitions checked: ${explored}  time: ${seconds}s`);
if (found.size === 0) {
  log("RESULT: PASS - no invariant violated");
  process.exit(0);
}
log(`RESULT: FAIL - ${found.size} invariant(s) violated`);
for (const v of found.values()) {
  log(`\n  invariant: ${v.invariant}\n  detail:    ${v.detail}\n  shortest trace:`);
  v.trace.forEach((s, i) => log(`    ${i + 1}. ${s}`));
}
process.exit(1);
