#!/usr/bin/env node
// Proves each invariant in inflight-explore.mjs can fail: every mutant below breaks lib/inflight.ts in one
// place (on a throwaway copy next to it, never in the real file) and the explorer must report the named invariant.
//
// Run: scripts/isolated.sh node --import tsx scripts/formal/inflight-mutants.mjs
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = readFileSync(join(root, "lib/inflight.ts"), "utf8");
const copy = join(root, "lib/inflightFvMutant.ts");

const MUTANTS = [
  { name: "cancel does not finish the job", expect: "terminal dominance",
    from: '    finishJob(requestId, { canceled: true, httpStatus: 499, errorCode: "GENERATION_CANCELED" });\n', to: "" },
  { name: "cancel does not abort the registered controller", expect: "abort delivery",
    from: "  if (aborted) controller!.abort();\n", to: "" },
  { name: "late controller is not aborted after a cancel", expect: "abort delivery",
    from: "  if (isJobCanceled(requestId) || isJobTrackingExpired(requestId)) {\n    controller.abort();\n    return;\n  }\n", to: "" },
  { name: "admission cap off by one", expect: "admission",
    from: "if (countActiveJobs() >= MAX_CONCURRENT_JOBS) {", to: "if (countActiveJobs() > MAX_CONCURRENT_JOBS) {" },
  { name: "terminal verdicts are not restored after a restart", expect: "restart keeps",
    from: "  if (terminalJobsRestored) return;\n  terminalJobsRestored = true;", to: "  return;\n  terminalJobsRestored = true;" },
  { name: "start keeps the old terminal snapshot in memory", expect: "exclusive state",
    from: "  terminalJobs.delete(requestId);\n  abortControllers.delete(requestId);\n  controllerRegisteredAt.delete(requestId);\n  logEvent(\"inflight\", \"start\"", to: "  abortControllers.delete(requestId);\n  controllerRegisteredAt.delete(requestId);\n  logEvent(\"inflight\", \"start\"" },
  { name: "expiry snapshot status becomes completed", expect: "expiry dominance",
    from: 'return { requestId: job.requestId, kind: job.kind, status: "error", startedAt', to: 'return { requestId: job.requestId, kind: job.kind, status: "completed", startedAt' },
  { name: "registering aborts a healthy controller", expect: "no spurious abort",
    from: "  abortControllers.set(requestId, controller);\n  controllerRegisteredAt.set(requestId, Date.now());\n}", to: "  abortControllers.set(requestId, controller);\n  controllerRegisteredAt.set(requestId, Date.now());\n  controller.abort();\n}" },
  { name: "tombstone guard ignored on admission", expect: "admission",
    from: 'if (respectCanceledTombstone && terminalJobs.get(requestId)?.status === "canceled") {', to: "if (false) {" },
];

let failed = 0;
try {
  for (const m of MUTANTS) {
    const hits = source.split(m.from).length - 1;
    if (hits !== 1) { console.log(`STALE  ${m.name}: pattern found ${hits} times in lib/inflight.ts - update the mutant`); failed += 1; continue; }
    writeFileSync(copy, source.replace(m.from, m.to));
    const run = spawnSync(process.execPath, ["--import", "tsx", join(root, "scripts/formal/inflight-explore.mjs"),
      "--target", copy, "--depth", "10", "--stop-on-first"], { cwd: root, encoding: "utf8", env: process.env });
    const caught = run.status === 1 && run.stdout.includes(`invariant: ${m.expect}`);
    console.log(`${caught ? "CAUGHT" : "MISSED"} ${m.name} -> ${m.expect}`);
    if (!caught) { failed += 1; console.log(run.stdout.split("\n").slice(-12).join("\n"), run.stderr.slice(-400)); }
  }
} finally {
  rmSync(copy, { force: true });
}
process.exit(failed ? 1 : 0);
