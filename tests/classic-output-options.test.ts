import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness } from "./_executionRouteHarness.ts";

if (executionTestProcess(import.meta.url)) {
  let harness: RouteHarness;
  let b64: string;
  before(async () => {
    harness = await openRouteHarness();
    const { chatgptAuthFilePath } = await import("../lib/chatgptAuth.ts");
    writeFileSync(chatgptAuthFilePath(), JSON.stringify({ tokens: { access_token: "fixture", account_id: "fixture-output" } }), { mode: 0o600 });
    b64 = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#abcdef" } }).jpeg().toBuffer()).toString("base64");
  });
  after(async () => { await harness.close(); });
  for (const enabled of [false, true]) test(`classic request forwards jpeg and gates compression: ${enabled}`, async () => {
    await harness.run("classic", {
      context: { oauthTransport: "native" },
      upstream: () => Response.json({ data: [{ b64_json: b64 }], output_format: "jpeg", quality: "medium", size: "1280x720", usage: { total_tokens: 7 } }),
    }, async (f) => {
      f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, outputCompression: enabled } };
      const response = await f.post({ provider: "oauth", model: "gpt-6-luna", prompt: "fixture output", mode: "direct",
        format: "jpeg", outputCompression: 60, size: "1024x1024", quality: "low", webSearchEnabled: false, sizeNudge: false });
      await f.waitSettled();
      assert.equal(response.status, 200);
      const calls = f.calls.filter((call) => call.url.endsWith("/images/generations"));
      assert.equal(calls.length, 1);
      const body = JSON.parse(calls[0].body);
      assert.equal(body.output_format, "jpeg");
      assert.equal(body.output_compression, enabled ? 60 : undefined);
      assert.match((await response.json()).image, /^data:image\/jpeg;/);
      const { listTerminalJobs } = await import("../lib/inflight.ts");
      const terminal = listTerminalJobs().find((job) => job.requestId === f.requestId);
      assert.deepEqual(terminal?.meta.echo, { render: { output_format: "jpeg", quality: "medium", size: "1280x720", usage: { total_tokens: 7 }, responseItems: [{ base64: true, url: false }] } });
      assert.equal(terminal?.meta.renderParts, 0);
    });
  });
  test("invalid compression is rejected without a provider POST", async () => {
    await harness.run("classic", { upstream: () => assert.fail("no upstream request expected") }, async (f) => {
      const response = await f.post({ provider: "oauth", model: "gpt-6-luna", prompt: "bad output", mode: "direct", format: "jpeg", outputCompression: 101 });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "INVALID_OUTPUT_COMPRESSION");
      assert.equal(f.calls.length, 0);
    });
  });
  for (const count of [0, 2]) test(`classic partial frames reach events only when requested: ${count}`, async () => {
    await harness.run("classic", {
      context: { oauthTransport: "native" },
      upstream: () => count ? new Response([
        { type: "image_generation.partial_image", partial_image_index: 0, b64_json: b64 },
        { type: "image_generation.completed", b64_json: b64 },
      ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
        : Response.json({ data: [{ b64_json: b64 }] }),
    }, async (f) => {
      f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, partialImages: 2 } };
      const response = await f.post({ provider: "oauth", model: "gpt-6-luna", prompt: "preview", mode: "direct", async: true,
        partialImages: count, format: "jpeg", size: "1024x1024", quality: "low", webSearchEnabled: false, sizeNudge: false });
      assert.equal(response.status, 202);
      assert.equal((await f.waitTerminal()).event, "done");
      await f.waitSettled();
      const calls = f.calls.filter((call) => call.url.endsWith("/images/generations"));
      assert.equal(calls.length, 1);
      assert.equal(JSON.parse(calls[0].body).partial_images, count || undefined);
      const frames = f.events.filter((event) => event.event === "partial");
      assert.equal(frames.length, count ? 1 : 0);
      if (count) assert.match(String((frames[0].data as { image: string }).image), /^data:image\/jpeg;base64,/);
    });
  });
}
