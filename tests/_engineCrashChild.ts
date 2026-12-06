/**
 * Child process of run-crash-recovery.test.ts: runs one node run through the real engine
 * against a fake provider and SIGKILLs itself at the named point. A kill, not an exception:
 * no finally block, no flush, no ledger update after it, exactly like a crashed app.
 *
 * Env: CRASH_DIR (app home), CRASH_POINT, CRASH_PROVIDER (oauth|kie), CRASH_PRIOR (1 = finish a
 * first run normally before the run that crashes).
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tinyPng } from "./_fakeProvider.ts";

const dir = process.env.CRASH_DIR!;
const point = process.env.CRASH_POINT ?? "none";
const provider = process.env.CRASH_PROVIDER ?? "oauth";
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
const { submitNodeRun } = await import("../lib/engine/submit.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const { saveNode } = await import("../lib/nodeStore.ts");

let armed = false;
const core = new RunCore({ hooks: { checkpoint(name) { if (armed && name === point) kill(); } } });
setRunCoreForTests(core);
const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", kieApiKey: "kie-fixture", rootDir: dir,
  config: { ...config, storage: { ...config.storage, generatedDir } } });
const png = await tinyPng();
// A source image that an edit run will read; the test checks it is byte-identical afterwards.
await saveNode(dir, { nodeId: "n_parent", b64: png.toString("base64"), generatedDir, meta: { prompt: "source" } });

const created = sessions.createSession({ title: "crash" });
const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [{ id: "n1", x: 0, y: 0, data: { prompt: "p", status: "empty" } }], edges: [] }) as { graphVersion: number };

function driver(): import("../lib/engine/core.ts").StepDriver {
  return { async dispatch(io) {
    appendFileSync(callsLog, `${io.resume ? "resume" : "dispatch"}\n`);
    if (armed && point === "provider-sent") kill();
    if (armed && point === "downloading") { io.accepted("task-crash"); kill(); }
    return { b64: png.toString("base64"), ext: "png", meta: { prompt: "p", provider: "fake" } };
  } };
}

async function oneRun(requestId: string, version: number, body: Record<string, unknown>) {
  const outcome = await submitNodeRun({ ctx, core, requestId, body: { prompt: "p", provider, size: "1024x1024", quality: "low", ...body },
    graph: { sessionId: created.id, graphVersion: version, targets: ["n1"], mode: "node" } });
  if (outcome.kind !== "created" || !outcome.attempt) throw new Error(`not created: ${JSON.stringify(outcome)}`);
  writeFileSync(join(dir, `ids-${requestId}.json`), JSON.stringify({ sessionId: created.id, runId: outcome.run.id, attemptId: outcome.attempt.id, requestId }));
  await core.checkpoint("run-created", outcome.attempt.id);
  return core.drive({ attemptId: outcome.attempt.id, driver: driver(), signal: new AbortController().signal, isCanceled: () => false, generatedDir });
}

if (process.env.CRASH_PRIOR === "1") {
  const prior = await oneRun("req-prior", saved.graphVersion, {});
  if (prior.state !== "succeeded") throw new Error(`prior run did not succeed: ${prior.state}`);
}
armed = true;
await oneRun("req-crash", saved.graphVersion, process.env.CRASH_EDIT === "1" ? { parentNodeId: "n_parent" } : {});
// Reaching here means the kill point never fired.
writeFileSync(join(dir, "completed-without-crash"), "1");
process.exit(0);
