import assert from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
before(async () => { h = await startHarness("retry-failed"); app = await startClassicApp(h); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => h.reset());

const defaults = { quality: "low", size: "1024x1024", format: "png", moderation: "low", provider: "oauth", model: "gpt-6-luna" };

it("retries one failed image from three and replays the retry without another provider call", async () => {
  h.script("success", "reject", "success");
  const body = { ...defaults, prompt: "retry one failed image", n: 3 };
  await app.generate({ ...body, requestId: "retry-source" });
  const source = await h.settled("retry-source");
  assert.equal(h.state.renderCalls, 3);
  const retry = { ...body, requestId: "retry-new" };
  const headers = { "Idempotency-Key": "retry-new-key" };
  const response = await app.post(`/api/runs/${source.runId}/retry-failed`, retry, headers);
  assert.equal(response.status, 200);
  const next = await h.settled("retry-new");
  assert.equal(next.steps.length, 1);
  assert.equal(next.state, "succeeded");
  assert.equal(h.state.renderCalls, 4);
  assert.equal((await app.post(`/api/runs/${source.runId}/retry-failed`, retry, headers)).status, 200);
  assert.equal(h.state.renderCalls, 4);
});

it("does not submit an unknown image as a failed retry", async () => {
  h.script("drop");
  await app.generate({ prompt: "unknown retry", requestId: "unknown-source" });
  const source = await h.settled("unknown-source");
  const response = await app.post(`/api/runs/${source.runId}/retry-failed`, { ...defaults, prompt: "unknown retry", requestId: "unknown-new" }, { "Idempotency-Key": "unknown-new-key" });
  assert.equal(response.status, 400);
  assert.equal(h.state.renderCalls, 1);
});

it("rejects changed inputs before submitting a failed retry", async () => {
  h.script("reject");
  await app.generate({ prompt: "original retry", requestId: "changed-source" });
  const source = await h.settled("changed-source");
  const response = await app.post(`/api/runs/${source.runId}/retry-failed`, { ...defaults, prompt: "different retry", requestId: "changed-new" }, { "Idempotency-Key": "changed-new-key" });
  assert.equal(response.status, 400);
  assert.equal(h.state.renderCalls, 1);
});

it("retries the definite failure while leaving an unknown sibling unresolved", async () => {
  h.script("reject", "drop");
  const body = { ...defaults, prompt: "mixed retry states", n: 2 };
  await app.generate({ ...body, requestId: "mixed-source" });
  const source = await h.settled("mixed-source");
  const response = await app.post(`/api/runs/${source.runId}/retry-failed`, { ...body, requestId: "mixed-new" }, { "Idempotency-Key": "mixed-new-key" });
  assert.equal(response.status, 200);
  assert.equal(h.state.renderCalls, 3);
  assert.equal((await h.settled("mixed-new")).steps.length, 1);
  assert.equal((await h.settled("mixed-source")).state, "unknown");
});
