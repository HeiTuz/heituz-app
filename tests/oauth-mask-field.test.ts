/**
 * Edit mask as a real field (image lane upgrades, S8). `imageLane.maskField` is `guide` (the mask is one more input image, the
 * way it always was) or `native` (the render form carries it as `mask`, so it takes no input slot). The planner sees the mask
 * as a trailing guide image either way. A rejected `native` mask is a failed request: the lane never resends it as a guide.
 * The `mask: { image_url }` JSON shape is assumed from the public docs until live check C3.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson, plannerSse } from "./_oauthNativeFixture.ts";

const OAUTH = "http://oauth-fixture.invalid";
const BASE = { provider: "oauth", model: "gpt-6-luna", prompt: "mask fixture", quality: "high", size: "1024x1024", moderation: "low",
  mode: "direct", reasoningEffort: "medium", webSearchEnabled: false, sizeNudge: false, format: "png" };

async function formOf(call: UpstreamCall) {
  return new Request(call.url, { method: "POST", headers: call.headers, body: call.raw as unknown as BodyInit }).formData();
}
const endpointOf = (call: UpstreamCall) => call.url.slice(OAUTH.length);
const withMaskField = (f: RouteCase, maskField: "guide" | "native") => {
  f.ctx.config = { ...f.ctx.config, imageLane: { ...f.ctx.config.imageLane, maskField } };
};

if (executionTestProcess(import.meta.url)) describe("native edit mask", { concurrency: false }, () => {
  let harness: RouteHarness;
  let red: string, green: string, mask: string;
  const solid = async (width: number, height: number, [r, g, b]: [number, number, number], alpha = 1) =>
    (await sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha } } }).png().toBuffer()).toString("base64");
  before(async () => {
    harness = await openRouteHarness();
    red = await solid(8, 8, [255, 0, 0]);
    green = await solid(8, 8, [0, 255, 0]);
    mask = await solid(8, 8, [0, 0, 0], 0.5);
  });
  after(async () => { await harness?.close(); });

  it("native: the edit POST carries the mask as its own part, not among the images, and the Codex JSON gets mask.image_url", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      withMaskField(f, "native");
      const response = await f.post({ ...BASE, image: green, mask: `data:image/png;base64,${mask}` });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/images/edits"]);
      const form = await formOf(f.calls[0]!);
      assert.equal(form.getAll("image").length, 1);
      assert.equal((form.get("mask") as File).type, "image/png");
      const { editsFormToJson } = await import("../lib/codexBackend/normalize.ts");
      const json = await editsFormToJson(form) as { images: unknown[]; mask: { image_url: string } };
      assert.equal(json.images.length, 1);
      assert.equal(json.mask.image_url, `data:image/png;base64,${mask}`);
    });
  });

  it("guide (the default): the mask is the last input image and there is no mask part", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      const response = await f.post({ ...BASE, image: green, mask: `data:image/png;base64,${mask}` });
      assert.equal(response.status, 200);
      await f.waitSettled();
      const form = await formOf(f.calls[0]!);
      assert.deepEqual(form.getAll("image").map((file) => (file as File).type), ["image/jpeg", "image/png"]);
      assert.equal(form.get("mask"), null);
      const { editsFormToJson } = await import("../lib/codexBackend/normalize.ts");
      assert.equal("mask" in await editsFormToJson(form), false);
    });
  });

  it("native: the source and fifteen references still fit, because the mask takes no input slot; guide holds the references to fourteen", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      const { editViaResponses } = await import("../lib/responsesImageAdapter.ts");
      const { checkImageExecutionAdmission } = await import("../lib/providers/execution/admission.ts");
      const admit = (referenceCount: number, hasMaskGuide: boolean) => checkImageExecutionAdmission(f.ctx, {
        provider: "oauth", surface: "edit", referenceCount, hasSource: true, hasMaskGuide })?.code ?? null;
      assert.deepEqual([admit(15, false), admit(16, false)], [null, "TOO_MANY_INPUT_IMAGES"], "native: source + fifteen");
      assert.deepEqual([admit(14, true), admit(15, true)], [null, "TOO_MANY_INPUT_IMAGES"], "guide: source + fourteen + mask");
      withMaskField(f, "native");
      await editViaResponses("oauth", "mask fixture", green, "high", "1024x1024", "low", "direct", f.ctx, null,
        { model: "gpt-6-luna", webSearchEnabled: false, references: Array(15).fill(green), mask });
      assert.equal(f.calls.length, 1);
      const form = await formOf(f.calls[0]!);
      assert.equal(form.getAll("image").length, 16);
      assert.ok(form.get("mask"));
    });
  });

  it("the planner sees the mask as a trailing guide image in native mode too", async () => {
    await harness.run("edit", { upstream: (call) => (endpointOf(call) === "/v1/responses" ? plannerSse(["recolor the masked area"]) : imagesJson(red)) }, async (f) => {
      withMaskField(f, "native");
      const response = await f.post({ ...BASE, mode: "auto", image: green, mask: `data:image/png;base64,${mask}` });
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(f.calls.map(endpointOf), ["/v1/responses", "/v1/images/edits"]);
      const content = JSON.parse(f.calls[0]!.body).input[1].content;
      assert.deepEqual(content.map((part: { type: string }) => part.type), ["input_image", "input_image", "input_text"]);
      assert.match(content[2].text, /edit mask guide/);
      const form = await formOf(f.calls[1]!);
      assert.equal(form.getAll("image").length, 1);
      assert.ok(form.get("mask"));
    });
  });

  it("native: a mask the upstream rejects is a failed request, with one POST and no resend as a guide", async () => {
    await harness.run("edit", { upstream: () => Response.json({ error: { message: "Unknown parameter: 'mask'." } }, { status: 400 }) }, async (f) => {
      withMaskField(f, "native");
      const response = await f.post({ ...BASE, image: green, mask: `data:image/png;base64,${mask}` });
      assert.ok(response.status >= 400);
      await f.waitSettled();
      assert.equal(f.calls.length, 1);
    });
  });

  it("native: when compression scales the source down, the mask is scaled to the sent source's size", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      const { editViaResponses } = await import("../lib/responsesImageAdapter.ts");
      withMaskField(f, "native");
      await editViaResponses("oauth", "mask fixture", await solid(4000, 100, [0, 255, 0]), "high", "1024x1024", "low", "direct", f.ctx, null,
        { model: "gpt-6-luna", webSearchEnabled: false, mask: await solid(4000, 100, [0, 0, 0], 0.5) });
      const form = await formOf(f.calls[0]!);
      const sizeOf = async (file: unknown) => {
        const { width, height } = await sharp(Buffer.from(await (file as File).arrayBuffer())).metadata();
        return [width, height];
      };
      assert.deepEqual(await sizeOf(form.get("image")), [3840, 96]);
      assert.deepEqual(await sizeOf(form.get("mask")), [3840, 96]);
    });
  });

  it("native: scaling the mask keeps its alpha, so the transparent half stays transparent and the opaque half opaque", async () => {
    await harness.run("edit", { upstream: () => imagesJson(red) }, async (f) => {
      const { editViaResponses } = await import("../lib/responsesImageAdapter.ts");
      withMaskField(f, "native");
      const half = await sharp({ create: { width: 2000, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
        .composite([{ input: { create: { width: 1000, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }, left: 0, top: 0, blend: "dest-out" }])
        .png().toBuffer();
      await editViaResponses("oauth", "mask fixture", await solid(4000, 100, [0, 255, 0]), "high", "1024x1024", "low", "direct", f.ctx, null,
        { model: "gpt-6-luna", webSearchEnabled: false, mask: half.toString("base64") });
      const form = await formOf(f.calls[0]!);
      const { data, info } = await sharp(Buffer.from(await (form.get("mask") as File).arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const alphaAt = (x: number) => data[(Math.floor(info.height / 2) * info.width + x) * info.channels + 3];
      assert.deepEqual([info.width, info.height], [3840, 96]);
      assert.deepEqual([alphaAt(100), alphaAt(info.width - 100)], [0, 255]);
    });
  });
});
