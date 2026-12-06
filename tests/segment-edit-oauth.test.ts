/**
 * A selection edit on the ChatGPT lane (the one the dialog uses by default). The edit mask rides as one more input image (`guide`, the
 * way it always was) or as the render form's own `mask` part (`native`); either way the server built it from the library picture, and the
 * answer is blended back so the picture outside the selection is the original's own.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";
import { seedSegments } from "./_segmentSeed.ts";
import { texturedRgb } from "./_segmentTexture.ts";

const OAUTH = "http://oauth-fixture.invalid";
const BASE = { provider: "oauth", model: "gpt-6-luna", prompt: "turn the cat blue", quality: "high", moderation: "low",
  mode: "direct", reasoningEffort: "medium", webSearchEnabled: false, format: "png" };
const W = 400, H = 300, RECT = { x: 150, y: 100, width: 80, height: 60 };
const endpointOf = (call: UpstreamCall) => call.url.slice(OAUTH.length);
const formOf = (call: UpstreamCall) => new Request(call.url, { method: "POST", headers: call.headers, body: call.raw as unknown as BodyInit }).formData();
const withMaskField = (f: RouteCase, maskField: "guide" | "native") => { f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, maskField } }; };
const png = (image: { width: number; height: number; data: Buffer }) => sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).png().toBuffer();

if (executionTestProcess(import.meta.url)) describe("selection edit on the ChatGPT lane", { concurrency: false }, () => {
  let harness: RouteHarness;
  before(async () => { harness = await openRouteHarness(); });
  after(async () => { await harness?.close(); });

  async function run(maskField: "guide" | "native", check: (f: RouteCase, form: FormData, original: Buffer) => Promise<void>) {
    const original = texturedRgb(W, H, 61), result = await png(texturedRgb(W, H, 62));
    await harness.run("edit", { upstream: () => imagesJson(result.toString("base64")) }, async (f) => {
      withMaskField(f, maskField);
      await seedSegments(null, { root: f.generatedDir, source: await png(original), frame: { width: W, height: H }, sourceSize: { width: W, height: H },
        segments: [{ index: 0, name: "cat", ...RECT }] });
      const response = await f.post({ ...BASE, selection: { source: "source.png", indexes: [0], invert: false, edge: "narrow" } });
      const answer = await response.json() as Record<string, any>;
      assert.equal(response.status, 200, JSON.stringify(answer));
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/images/edits"]);
      assert.equal(answer.selection.mode, "mask");
      const [file] = (await readdir(f.generatedDir)).filter((name) => name.endsWith(".png") && name !== "source.png" && !name.includes("thumb"));
      assert.ok(file, "the blended result is in the library");
      const saved = await sharp(await readFile(join(f.generatedDir, file))).removeAlpha().raw().toBuffer();
      for (const [x, y] of [[5, 5], [390, 290], [5, 290], [390, 5]] as const) {
        const i = (y * W + x) * 3;
        assert.ok(saved.subarray(i, i + 3).equals(original.data.subarray(i, i + 3)), `outside ${x},${y} is the original's`);
      }
      assert.equal(JSON.parse(await readFile(join(f.generatedDir, `${file}.json`), "utf8")).maskOutsidePreserved, true);
      await check(f, await formOf(f.calls[0]!), await png(original));
    });
  }

  it("guide (the default): the server's edit mask is the last input image, with no mask part, and the answer is blended back", async () => {
    await run("guide", async (_f, form) => {
      assert.equal(form.getAll("image").length, 2, "the source and the mask guide");
      assert.equal(form.get("mask"), null);
      const guide = Buffer.from(await (form.getAll("image")[1] as File).arrayBuffer());
      assert.equal((await sharp(guide).metadata()).hasAlpha, true);
    });
  });

  it("native: the same mask goes as the render form's own mask part and takes no input slot", async () => {
    await run("native", async (_f, form) => {
      assert.equal(form.getAll("image").length, 1);
      const mask = form.get("mask") as File;
      assert.equal(mask.type, "image/png");
      const sent = await sharp(Buffer.from(await (form.getAll("image")[0] as File).arrayBuffer())).metadata();
      const meta = await sharp(Buffer.from(await mask.arrayBuffer())).metadata();
      assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [sent.width, sent.height, true], "the mask has the sent picture's size");
      const alpha = await sharp(Buffer.from(await mask.arrayBuffer())).ensureAlpha().extractChannel("alpha").raw().toBuffer();
      assert.deepEqual(new Set(alpha), new Set([0, 255]), "edit area and keep area, nothing between");
    });
  });
});
