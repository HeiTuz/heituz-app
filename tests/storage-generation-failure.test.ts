import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, responsesSse } from "./_executionRouteHarness.ts";
import sharp from "sharp";

if (executionTestProcess(import.meta.url)) test("the real generation entry fails on a blocked configured path before any provider request", async () => {
  const harness = await openRouteHarness();
  try {
    await harness.run("classic", { context: { apiKey: "fixture-api-key" },
      upstream: () => { throw Error("A provider must not be called for an unusable save path"); },
    }, async fixture => {
      const blockedPath = join(fixture.generatedDir, "configured-path-is-a-file");
      await writeFile(blockedPath, "keep existing bytes");
      fixture.ctx.config.storage.generatedDir = blockedPath;
      const response = await fixture.post({ provider: "api", model: "gpt-5.4", prompt: "Preserve this input",
        mode: "direct", quality: "medium", size: "1024x1024", format: "png" });
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.ok(["EEXIST", "ENOTDIR"].includes(body.code), JSON.stringify(body));
      assert.ok(!body.images && body.ok !== true);
      await fixture.waitSettled();
      assert.equal(fixture.calls.length, 0);
      assert.equal(await readFile(blockedPath, "utf8"), "keep existing bytes");
      assert.deepEqual(await readdir(fixture.generatedDir), ["configured-path-is-a-file"]);
    });
    await verifyFirstUse(harness);
  } finally { await harness.close(); }
});

async function verifyFirstUse(harness: Awaited<ReturnType<typeof openRouteHarness>>) {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  await harness.run("classic", { context: { apiKey: "fixture-api-key" }, upstream: () => responsesSse([
      { type: "response.output_item.done", item: { type: "image_generation_call", result: png.toString("base64") } },
      { type: "response.completed", response: { usage: { total_tokens: 1 } } },
    ]) }, async fixture => {
      await rm(fixture.generatedDir, { recursive: true });
      await assert.rejects(access(fixture.generatedDir), { code: "ENOENT" });
      const response = await fixture.post({ provider: "api", model: "gpt-5.4", prompt: "First-use fixture",
        mode: "direct", quality: "medium", size: "1024x1024", format: "png" });
      assert.equal(response.status, 200);
      const body = await response.json();
      await fixture.waitSettled();
      assert.equal(fixture.calls.length, 1);
      assert.equal(fixture.ctx.config.storage.generatedDir, fixture.generatedDir);
      const filename = body.filename ?? body.images?.[0]?.filename;
      assert.ok(filename);
      const bytes = await readFile(join(fixture.generatedDir, filename));
      assert.equal((await sharp(bytes).metadata()).width, 8);
    });
}
