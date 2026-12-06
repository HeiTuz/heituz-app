/**
 * Partial image streaming through the node route (image lane upgrades, S9): with `imageLane.partialImages` on, a GPT node run that
 * streams to the client asks the render for partial frames and relays each as a `partial` event; with the switch off the same run
 * posts a plain render. Counted at the fake upstream.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";

const BASE = { provider: "oauth", model: "gpt-6-luna", prompt: "partial fixture", quality: "high", size: "1024x1024", moderation: "low",
  mode: "direct", reasoningEffort: "medium", webSearchEnabled: false, searchMode: "off", format: "png" };
const sse = (events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  { status: 200, headers: { "content-type": "text/event-stream" } });
const bodyOf = (call: UpstreamCall) => JSON.parse(call.body) as Record<string, unknown>;

if (executionTestProcess(import.meta.url)) describe("node route partial frames", { concurrency: false }, () => {
  let harness: RouteHarness;
  before(async () => { harness = await openRouteHarness(); });
  after(async () => { await harness?.close(); });

  it("switch on: the render asks for stream + partial_images, each frame is relayed as a partial event, one POST", async () => {
    await harness.run("node", { upstream: () => sse([
      { type: "image_generation.partial_image", partial_image_index: 0, b64_json: "UEFSVDA=" },
      { type: "image_generation.partial_image", partial_image_index: 1, b64_json: "UEFSVDE=" },
      { type: "image_generation.completed", b64_json: "RklOQUw=", usage: { total_tokens: 7 } },
    ]) }, async (f) => {
      f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, partialImages: 2 } };
      const response = await f.post(BASE, { Accept: "text/event-stream" });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.match(f.calls[0]!.url, /\/v1\/images\/generations$/);
      assert.equal(bodyOf(f.calls[0]!).stream, true);
      assert.equal(bodyOf(f.calls[0]!).partial_images, 2);
      assert.deepEqual(f.events.filter((e) => e.event === "partial").map((e) => (e.data as { index: number }).index), [0, 1]);
      assert.ok(text.indexOf("event: partial") < text.indexOf("event: done"));
    });
  });

  it("switch off (the default): the same run posts a plain render and no partial event", async () => {
    await harness.run("node", { upstream: () => imagesJson("RklOQUw=") }, async (f) => {
      const response = await f.post(BASE, { Accept: "text/event-stream" });
      assert.equal(response.status, 200);
      await response.text();
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
      assert.equal("stream" in bodyOf(f.calls[0]!), false);
      assert.equal("partial_images" in bodyOf(f.calls[0]!), false);
      assert.equal(f.events.filter((e) => e.event === "partial").length, 0);
    });
  });
});
