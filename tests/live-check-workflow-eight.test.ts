import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkWorkflowPlan, runWorkflowEight, WORKFLOW_APPROVAL } from "../scripts/live-check/workflowEight.mjs";

const plan = () => ({ planHash: "hash", summary: { estimate: { byUnit: { images: 8 } } }, steps: [
  { nodeType: "mpw.enhance", disposition: "run", lane: { provider: "mpw:codex", model: "gpt-6.1-sol" } },
  ...Array.from({ length: 8 }, () => ({ nodeType: "image.generate", disposition: "run", lane: { provider: "grok", model: "grok-imagine-image-2.0" } })),
] });

test("workflow approval is pinned to eight Grok images and one MPW call", () => {
  assert.doesNotThrow(() => checkWorkflowPlan(plan()));
  const tooMany = plan(); tooMany.steps.push(tooMany.steps[1]!);
  assert.throws(() => checkWorkflowPlan(tooMany), /COUNT_MISMATCH/);
  const wrongLane = plan(), image = wrongLane.steps[1]!;
  assert.ok("lane" in image); image.lane.provider = "grok-api";
  assert.throws(() => checkWorkflowPlan(wrongLane), /LANE_MISMATCH/);
  const extra = plan(); extra.steps.push(extra.steps[0]!);
  assert.throws(() => checkWorkflowPlan(extra), /EXTRA_STEPS/);
  const grokMpw = plan(), mpw = grokMpw.steps[0]!;
  assert.ok("lane" in mpw); mpw.lane.provider = "mpw:grok";
  assert.throws(() => checkWorkflowPlan(grokMpw), /MPW_MISMATCH/);
  const lunaMpw = plan(), luna = lunaMpw.steps[0]!;
  assert.ok("lane" in luna); luna.lane.model = "gpt-6-luna";
  assert.throws(() => checkWorkflowPlan(lunaMpw), /MPW_MISMATCH/);
});

test("one workflow submission saves eight receipts and a repeat cannot submit again", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "workflow-eight-"));
  let paidPosts = 0, requestId = "", grokStatus = "offline";
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const reply = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    if (path === "/api/health") return reply({ app: "imggen2", liveCheck: true, runtime: { oauth: { mode: "native" } } });
    if (path === "/api/grok/status") return reply({ status: grokStatus, auth: { loggedIn: true } });
    if (path === "/api/sessions/session") return reply({ session: { graphVersion: 1, nodes: [{ id: "mpw", data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "gpt-6.1-sol" } }, { id: "grok", data: { n: 8, provider: "grok", model: "grok-imagine-image-2.0" } }] } });
    if (path === "/api/runs" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)); requestId = body.requestId;
      assert.deepEqual(body.settings.mpw, { engine: "codex", models: { codex: "gpt-6.1-sol" } });
      if (body.dryRun) return reply(plan());
      paidPosts += 1; return reply({ runId: "run" });
    }
    if (path === "/api/runs") return reply({ runs: [{ requestId, runId: "run", state: "succeeded", steps: Array.from({ length: 8 }, (_, i) => ({ stepId: `s${i}`, state: "succeeded", nodeType: "image.generate", attempts: [{ result: { filename: `image-${i}.png`, nodeId: `n${i}`, width: 1, height: 1 } }] })) }] });
    if (path.startsWith("/generated/")) return new Response(new Uint8Array([1, 2, 3]));
    throw Error(`unexpected ${path}`);
  };
  const options = { server: "http://127.0.0.1:1", sessionId: "session", target: "grok", outDir, approval: WORKFLOW_APPROVAL, yes: true, fetchImpl, wait: async () => {} };
  try {
    await assert.rejects(runWorkflowEight(options), /LOGIN_REQUIRED/);
    assert.equal(paidPosts, 0);
    await rm(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    grokStatus = "ready";
    const result = await runWorkflowEight(options);
    assert.equal(result.saved, 8); assert.equal(paidPosts, 1);
    assert.equal((await readFile(join(outDir, "receipt.jsonl"), "utf8")).includes('"maxImages":8'), true);
    await assert.rejects(runWorkflowEight(options), /NO_REPLAY/);
    assert.equal(paidPosts, 1);
    assert.equal((await runWorkflowEight({ ...options, resume: true })).saved, 8);
    assert.equal(paidPosts, 1);
  } finally { await rm(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
