/**
 * GPT OAuth per-minute rate limits through the real classic route (lib/oauthImages.ts +
 * lib/responsesTransport.ts): the image lane never resends after a 429, transient or not. A
 * per-minute 429 fails after one POST as OAUTH_RATE_LIMITED; a usage cap fails the same way.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readdir } from "node:fs/promises";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const OAUTH = "http://oauth-fixture.invalid";
const BASE = { provider: "oauth", mode: "direct", model: "gpt-6-luna", prompt: "rate limited prompt", quality: "high",
  size: "1024x1024", moderation: "low", reasoningEffort: "medium", webSearchEnabled: false, sizeNudge: false, format: "png" };
const PER_MIN = "Rate limit reached for gpt-image-2-codex in organization org-fixture on input-images per min: "
  + "Limit 4000, Used 4000, Requested 3. Please try again in 7.5s.";

const endpointOf = (call: UpstreamCall) => call.url.slice(OAUTH.length);

function rejection(message: string, type: string) {
  return new Response(JSON.stringify({ error: { message, type, code: type } }), {
    status: 429, headers: { "content-type": "application/json" },
  });
}

if (executionTestProcess(import.meta.url)) describe("GPT OAuth rate-limit backoff lane", { concurrency: false }, () => {
  let harness: RouteHarness;
  before(async () => {
    harness = await openRouteHarness();
  });
  after(async () => { await harness?.close(); });

  it("a per-minute 429 is sent once, never replayed, and fails as rate limited", async () => {
    await harness.run("classic", { upstream: () => rejection(PER_MIN, "rate_limit_exceeded") }, async (f) => {
      const response = await f.post(BASE);
      assert.notEqual(response.status, 200);
      const body = await response.json();
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/images/generations"], "no second POST");
      assert.equal(response.status, 429);
      assert.equal(body.code, "OAUTH_RATE_LIMITED");
      assert.deepEqual((await readdir(f.generatedDir)).filter((file) => file.endsWith(".json")), []);
    });
  });

  it("a wordless 429 whose Retry-After exceeds one wait is not retried", async () => {
    const bare = () => new Response("", { status: 429, headers: { "retry-after": "3600" } });
    await harness.run("classic", { upstream: bare }, async (f) => {
      const response = await f.post(BASE);
      assert.notEqual(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/images/generations"]);
    });
  });

  it("a usage cap is not retried and nothing is saved", async () => {
    await harness.run("classic", { upstream: () => rejection("The usage limit has been reached", "usage_limit_reached") }, async (f) => {
      const response = await f.post(BASE);
      assert.notEqual(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/images/generations"]);
      assert.deepEqual((await readdir(f.generatedDir)).filter((file) => file.endsWith(".json")), []);
    });
  });
});
