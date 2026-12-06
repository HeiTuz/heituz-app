/**
 * Child process of fal-lane-restart.test.ts: runs one fal node run through the real engine and the real lane code against an in-memory
 * queue, and SIGKILLs itself at the named point. A kill, not an exception: no finally block, no flush, nothing written after it,
 * exactly like a crashed app. Just before the kill it writes what the queue holds (`queue.json`) so the parent can play the same queue.
 *
 * Env: CRASH_DIR (app home), CRASH_POINT (`fal:<checkpoint>`, `engine:<checkpoint>` or `status`).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tinyPng } from "./_fakeProvider.ts";
import { FakeFalQueue } from "./_fakeFalQueue.ts";

const dir = process.env.CRASH_DIR!;
const point = process.env.CRASH_POINT ?? "none";
const generatedDir = join(dir, "generated");
mkdirSync(generatedDir, { recursive: true });
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = generatedDir;
process.env.IMGGEN2_LOG_LEVEL = "silent";

const png = await tinyPng();
const fake = await FakeFalQueue.start(png);

const kill = (): never => {
  writeFileSync(join(dir, "queue.json"), JSON.stringify({ posts: fake.posts.length,
    requests: [...fake.requests.values()].map((request) => ({ id: request.id, endpoint: request.endpoint, payload: request.payload })) }));
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
};

const { config } = await import("../config.ts");
config.storage.dbPath = join(dir, "sessions.db");
config.storage.generatedDir = generatedDir;
const { RunCore } = await import("../lib/engine/core.ts");
const { setRunCoreForTests, peekProviderReceipt } = await import("../lib/engine/service.ts");
const { submitNodeRun } = await import("../lib/engine/submit.ts");
const { launchNodeRun } = await import("../lib/engine/launch.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { FAL_SEEDREAM55_MODEL } = await import("../lib/fal/models.ts");
const sessions = await import("../lib/sessionStore.ts");

let armed = false;
const core = new RunCore({ peekProviderTask: peekProviderReceipt, hooks: { checkpoint(name) { if (armed && point === `engine:${name}`) kill(); } } });
setRunCoreForTests(core);

const queue = fake.port();
const port = { ...queue, status: async (...args: Parameters<typeof queue.status>) => { if (armed && point === "status") kill(); return queue.status(...args); } };
const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: dir, config: { ...config, storage: { ...config.storage, generatedDir } },
  falPort: port, falPollDelayMs: 0,
  falCheckpoint: (name) => { if (armed && point === `fal:${name}`) kill(); } });

const created = sessions.createSession({ title: "crash" });
const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [{ id: "n1", x: 0, y: 0, data: { prompt: "p", status: "empty" } }], edges: [] }) as { graphVersion: number };

const body = { prompt: "a blue square", provider: "fal", model: FAL_SEEDREAM55_MODEL, size: "fal:1:1:1K", quality: "low", format: "png", async: true };
const outcome = await submitNodeRun({ ctx, core, requestId: "req-crash", body, graph: { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node" } });
if (outcome.kind !== "created" || !outcome.attempt) throw new Error(`not created: ${JSON.stringify(outcome)}`);
writeFileSync(join(dir, "ids.json"), JSON.stringify({ sessionId: created.id, runId: outcome.run.id, attemptId: outcome.attempt.id, requestId: "req-crash" }));
armed = true;
const res = { headersSent: false, writableEnded: false, status: () => res, json: () => res, setHeader: () => res, writeHead: () => res, write: () => true, end: () => res };
await launchNodeRun({ ctx, core, run: outcome.run, attempt: outcome.attempt, step: outcome.step, rawPrompt: "a blue square", res: res as never,
  mode: { async: true, stream: false }, startedAt: Date.now(), accepted: { requestId: "req-crash" } });
// Reaching here means the kill point never fired.
writeFileSync(join(dir, "completed-without-crash"), "1");
process.exit(0);
