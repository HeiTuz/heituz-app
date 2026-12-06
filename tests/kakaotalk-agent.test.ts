import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "kakaotalk-agent-"));
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
let ticks = 0;
mock.module(new URL("../lib/agentQueueWorker.ts", import.meta.url).href, {
  namedExports: { tickAgentQueueWorker: async () => { ticks += 1; } },
});
const { createKakaoAgent } = await import("../lib/kakaotalkAgent.ts");
const { requireRuntimeContext } = await import("../lib/runtimeContext.ts");
const { getAgentTurns, setAgentGenerationSettings, appendAgentTurn } = await import("../lib/agentStore.ts");
const { listAgentQueueItems, getAgentQueueItem, completeAgentQueueItem, claimNextAgentQueueItem } = await import("../lib/agentQueueStore.ts");
const db = await import("../lib/db.ts");
const originalFetch = globalThis.fetch;
const ctx = requireRuntimeContext({ apiKey: "fake-key", config: { log: { level: "silent" } } });
const agent = createKakaoAgent(ctx);
after(() => { globalThis.fetch = originalFetch; mock.restoreAll(); db.closeDb(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test("question dispatch invokes existing text responder and records reply in same session without queueing", async () => {
  const session = agent.session();
  setAgentGenerationSettings(session, { provider: "api" });
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls += 1;
    const body: unknown = JSON.parse(String(init?.body));
    assert.ok(body && typeof body === "object" && !("tools" in body));
    return new Response(JSON.stringify({ output_text: "fixture answer" }), { headers: { "content-type": "application/json" } });
  };
  try {
    const result = await agent.dispatch(session, "/question which style?");
    assert.deepEqual(result, { reply: "fixture answer", queueId: null });
    assert.equal(calls, 1);
    assert.equal(listAgentQueueItems(session).length, 0);
    assert.equal(getAgentTurns(session).at(-1)?.text, "fixture answer");
  } finally { globalThis.fetch = originalFetch; }
});

test("generation dispatch retains slash plan, session settings and queue worker entry", async () => {
  const session = agent.session();
  setAgentGenerationSettings(session, { provider: "api", generationStrategy: "auto" });
  const before = ticks;
  const result = await agent.dispatch(session, "/generate 2 fixture landscape");
  assert.ok(result.queueId);
  const item = getAgentQueueItem(result.queueId);
  assert.equal(item?.sessionId, session);
  assert.equal(item?.plan.plannedVariants, 2);
  assert.equal(item?.plan.source, "slash-command");
  assert.equal(item?.options.provider, "api");
  assert.equal(ticks, before + 1);
  assert.equal(agent.result(result.queueId), null);
  assert.equal(claimNextAgentQueueItem({ maxGlobalRunning: 2, maxSessionRunning: 1 })?.id, result.queueId);
  appendAgentTurn({ sessionId: session, role: "assistant", text: "fixture completed", status: "complete" });
  completeAgentQueueItem(result.queueId, []);
  assert.equal(agent.result(result.queueId), "fixture completed");
});

test("plain prompt keeps automatic planner eligibility and missing sessions fail closed", async () => {
  const session = agent.session();
  setAgentGenerationSettings(session, { generationStrategy: "auto" });
  const result = await agent.dispatch(session, "a fixture landscape");
  assert.ok(result.queueId);
  const item = getAgentQueueItem(result.queueId);
  assert.ok(item?.plan.source === "auto-default" || item?.plan.source === "auto-request");
  assert.equal(item.plan.command, null);
  assert.throws(() => agent.session("missing"));
  await assert.rejects(agent.dispatch("missing", "test"));
});

test("plain prompts use the same fallback reader and automatic maximum as the app", async () => {
  const session = agent.session();
  setAgentGenerationSettings(session, { generationStrategy: "auto", maxAutoVariants: 2 });
  const still = await agent.dispatch(session, "열대 해변의 영상미 있는 사진");
  assert.ok(still.queueId);
  const stillPlan = getAgentQueueItem(still.queueId)?.plan;
  assert.equal(stillPlan?.mode, "single");
  assert.equal(stillPlan?.plannedVariants, 1);
  const batch = await agent.dispatch(session, "고양이 10장 그려줘");
  assert.ok(batch.queueId);
  const item = getAgentQueueItem(batch.queueId);
  assert.equal(item?.plan.requestedVariants, 10);
  assert.equal(item?.plan.plannedVariants, 2);
  // The worker hands these options to the LLM planner, which applies the same maximum.
  assert.equal(item?.options.maxAutoVariants, 2);
});
