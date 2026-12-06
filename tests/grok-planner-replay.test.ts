import { after, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { planGrokVideo } from "../lib/grokVideoAdapter.js";
import { grokFetchWithRetry } from "../lib/grokUpstreamRetry.js";
import { config } from "../config.js";
import { seedGrokAuth } from "./_grokAuthFixture.ts";

// Replay is stated by the call site: planners ("safe") are replayed after a 503, an image POST
// ("never") sees its first response. Everything is counted at the fake upstream.

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const grokAuth = seedGrokAuth();
after(() => { grokAuth.cleanup(); });

function ctx() {
  return {
    config: { ...config, grokProvider: { ...config.grokProvider, plannerModel: "grok-4.3",
      searchTimeoutMs: 2_000, plannerTimeoutMs: 2_000, videoPlanTotalTimeoutMs: 30_000 } },
    packageVersion: "test",
    grokAuthConfigDir: grokAuth.configDir,
  } as any; // justified: RouteRuntimeContext is a loose runtime bag; every Grok adapter test builds it this way
}

const plannerJson = () => new Response(JSON.stringify({
  choices: [{ message: { role: "assistant", tool_calls: [{ type: "function",
    function: { name: "generate_video", arguments: JSON.stringify({ prompt: "planned prompt" }) } }] } }],
}), { status: 200, headers: { "content-type": "application/json" } });

const searchOk = () => new Response(JSON.stringify({
  output: [{ type: "message", content: [{ type: "output_text", text: "brief: snowy field, golden hour" }] }],
}), { status: 200, headers: { "content-type": "application/json" } });

describe("Grok replay is stated by the call site", () => {
  it("replay 'safe': a planner 503 followed by 200 sends the planner POST twice and succeeds", async () => {
    const posts: string[] = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/responses")) return searchOk();
      posts.push(`${init?.method} ${url}`);
      return posts.length === 1 ? new Response("busy", { status: 503, headers: { "retry-after": "0" } }) : plannerJson();
    }) as typeof fetch; // justified: a narrowed stub cannot satisfy the full fetch overload set
    const plan = await planGrokVideo("a red fox runs through snow", ctx(), {
      mode: "text-to-video", duration: 5, resolution: "480p", requestId: "t_replay_safe",
    });
    assert.equal(posts.length, 2);
    assert.ok(posts.every((post) => post.startsWith("POST ") && post.includes("/v1/chat/completions")));
    assert.equal(plan.prompt, "planned prompt");
    assert.equal(plan.plannerDegraded, undefined);
  });

  it("replay 'never': an image POST that answers 503 is called once and the 503 is returned", async () => {
    let calls = 0;
    const res = await grokFetchWithRetry(async () => { calls++; return new Response("busy", { status: 503 }); }, { replay: "never" });
    assert.equal(calls, 1);
    assert.equal(res.status, 503);
  });

  it("replay 'never': a connection reset is thrown after one call, not replayed", async () => {
    let calls = 0;
    await assert.rejects(grokFetchWithRetry(async () => {
      calls++;
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    }, { replay: "never" }), /socket hang up/);
    assert.equal(calls, 1);
  });

  it("replay 'never': an already aborted signal sends nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await assert.rejects(grokFetchWithRetry(async () => { calls++; return new Response("ok"); },
      { replay: "never", signal: controller.signal }));
    assert.equal(calls, 0);
  });
});
