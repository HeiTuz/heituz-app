/**
 * Child process of run-multistep-crash.test.ts: plans and runs an upstream run of three chained nodes through the
 * real engine against an in-memory provider and SIGKILLs itself at the named point. A kill, not an exception: no
 * finally block, no flush, no ledger update after it, exactly like a crashed app.
 *
 * Env: CRASH_DIR (app home), CRASH_POINT (committed | submitting-a | provider-sent-b | after-a-result).
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tinyPng } from "./_fakeProvider.ts";

const dir = process.env.CRASH_DIR!;
const point = process.env.CRASH_POINT ?? "none";
const generatedDir = join(dir, "generated");
const callsLog = join(dir, "provider-calls.log");
mkdirSync(generatedDir, { recursive: true });
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = generatedDir;
process.env.IMGGEN2_LOG_LEVEL = "silent";

const kill = (): never => {
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
};

const { config } = await import("../config.ts");
config.storage.dbPath = join(dir, "sessions.db");
config.storage.generatedDir = generatedDir;
const { RunCore } = await import("../lib/engine/core.ts");
const { setRunCoreForTests } = await import("../lib/engine/service.ts");
const { planRun, commitPlannedRun } = await import("../lib/engine/runPlanner.ts");
const { RunExecutor } = await import("../lib/engine/runExecutor.ts");
const { specsOf } = await import("../lib/engine/multiRun.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");

let armed = false;
let firstAttempt = "";
const core = new RunCore({ hooks: { checkpoint(name, info) { if (armed && point === "submitting-a" && name === "submitting-committed" && info.attemptId === firstAttempt) kill(); } } });
setRunCoreForTests(core);
const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: dir, config: { ...config, storage: { ...config.storage, generatedDir } } });
const png = await tinyPng();

const created = sessions.createSession({ title: "crash" });
const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
  nodes: ["a", "b", "c"].map((id) => ({ id, x: 0, y: 0, data: { prompt: `crash ${id}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } })),
  edges: [{ id: "e0", source: "a", target: "b", data: { toPort: "source", toIndex: 0 } }, { id: "e1", source: "b", target: "c", data: { toPort: "source", toIndex: 0 } }] }) as { graphVersion: number };

const planned = await planRun({ ctx, core, submission: { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["c"], mode: "upstream", requestId: "req-crash",
  settings: { quality: "low" } } });
if (planned.ok === false) throw new Error(`not planned: ${JSON.stringify(planned.rejection)}`);
const outcome = commitPlannedRun(core, planned.planned, undefined, created.id);
if (outcome.kind !== "created") throw new Error(`not created: ${outcome.kind}`);
const specs = specsOf(planned.planned);
firstAttempt = specs[0]!.attemptId;
writeFileSync(join(dir, "ids.json"), JSON.stringify({ sessionId: created.id, runId: outcome.run.id, attempts: Object.fromEntries(specs.map((spec) => [spec.nodeId, spec.attemptId])) }));
armed = true;
if (point === "committed") kill();

const runner = { async run(spec: (typeof specs)[number]) {
  const driver = { async dispatch() {
    appendFileSync(callsLog, `${spec.nodeId}\n`);
    if (armed && point === "provider-sent-b" && spec.nodeId === "b") kill();
    return { b64: png.toString("base64"), ext: "png", meta: { prompt: spec.nodeId, provider: "fake" } };
  } };
  const result = await core.drive({ attemptId: spec.attemptId, driver, signal: new AbortController().signal, isCanceled: () => false, generatedDir });
  if (result.state === "succeeded" && spec.nodeId === "a") {
    const file = join(generatedDir, result.committed.filename);
    writeFileSync(join(dir, "a-result.json"), JSON.stringify({ filename: result.committed.filename, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") }));
    if (point === "after-a-result") kill();
  }
} };
await new RunExecutor(core, outcome.run.id, specs, runner, { concurrency: 1, spendCap: null }).execute();
// Reaching here means the kill point never fired.
writeFileSync(join(dir, "completed-without-crash"), "1");
process.exit(0);
