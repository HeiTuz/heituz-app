import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { FAL_RATIOS, FAL_SEEDREAM_LIMITS, FAL_SEEDREAM_RATIOS, FAL_SEEDREAM55_TIERS, falSizeValue, isFalSize, parseFalSize, seedreamImageSize } from "../lib/fal/size.ts";
import { buildFalRequest } from "../lib/fal/payload.ts";
import { derivedQueueUrls, falEndpointFor, falProviderRefLimit, isFalModel } from "../lib/fal/models.ts";
import { falInputProblem } from "../lib/fal/constraint.ts";
import { FalError } from "../lib/fal/types.ts";

/** What the picker offers, and what the one fal-lane model is asked for. */

test("every ratio at every tier maps to a Seedream size inside its limits", () => {
  for (const ratio of FAL_SEEDREAM_RATIOS) for (const tier of FAL_SEEDREAM55_TIERS) {
    const { width, height } = seedreamImageSize(ratio, tier);
    const where = `${ratio} ${tier} -> ${width}x${height}`;
    assert.equal(width % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.equal(height % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.ok(width * height >= FAL_SEEDREAM_LIMITS.minPixels && width * height <= FAL_SEEDREAM_LIMITS.maxPixels, where);
    assert.ok(Math.max(width, height) / Math.min(width, height) <= FAL_SEEDREAM_LIMITS.maxAspect * 1.07, where);
  }
  assert.ok(FAL_RATIOS.every((ratio) => (FAL_SEEDREAM_RATIOS as readonly string[]).includes(ratio)));
});

test("the sizes the plan names", () => {
  assert.deepEqual(seedreamImageSize("1:1", "1K"), { width: 1024, height: 1024 });
  assert.deepEqual(seedreamImageSize("1:1", "2K"), { width: 2048, height: 2048 });
  assert.deepEqual(seedreamImageSize("16:9", "2K"), { width: 2720, height: 1536 });
});

test("a size is read only in the lane's own encoding; the legacy squares mean 1:1 of their tier", () => {
  assert.deepEqual(parseFalSize("fal:16:9:4K"), { ratio: "16:9", tier: "4K" });
  assert.deepEqual(parseFalSize("1024x1024"), { ratio: "1:1", tier: "1K" });
  assert.deepEqual(parseFalSize("2048x2048"), { ratio: "1:1", tier: "2K" });
  for (const bad of ["fal:1:1:8K", "fal:1:1", "kie:1:1:1K", "auto", "1536x1024", "", null, 5]) assert.equal(parseFalSize(bad), null, String(bad));
  assert.equal(falSizeValue("4:3", "2K"), "fal:4:3:2K");
  assert.equal(isFalSize("fal:4:3:2K"), true);
  assert.equal(isFalSize("1024x1024"), false, "the legacy form is read but is not the lane's value");
});

test("models and endpoints: text-to-image without input images, edit with any; sub-path endpoints keep the app root for queue addresses", () => {
  assert.equal(isFalModel("seedream-5-5"), true);
  assert.equal(isFalModel("gpt-image-2-5-flare"), false, "a retired model is not a lane model");
  assert.equal(isFalModel("bytedance/seedream/v5.5/edit"), false, "the endpoint id is not a catalog id");
  assert.equal(falEndpointFor("seedream-5-5", 0), "bytedance/seedream/v5.5/text-to-image");
  assert.equal(falEndpointFor("seedream-5-5", 1), "bytedance/seedream/v5.5/edit");
  assert.equal(falProviderRefLimit("seedream-5-5"), 10);
  const id = "11111111-2222-4444-8888-555555555555";
  assert.deepEqual(derivedQueueUrls("https://queue.fal.run/", "bytedance/seedream/v5.5/edit", id), {
    statusUrl: `https://queue.fal.run/bytedance/seedream/requests/${id}/status`, responseUrl: `https://queue.fal.run/bytedance/seedream/requests/${id}`,
    cancelUrl: `https://queue.fal.run/bytedance/seedream/requests/${id}/cancel` });
  assert.equal(derivedQueueUrls("https://queue.fal.run", "workflows/acme/flow/step", id).responseUrl, `https://queue.fal.run/workflows/acme/flow/requests/${id}`);
});

const base = { model: "seedream-5-5" as const, size: "fal:1:1:1K", quality: "medium", format: "png", prompt: "p", referenceMaxB64Bytes: 4 * 1024 * 1024, maxBodyBytes: 24 * 1024 * 1024 };
const png = async (color: string) => (await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer()).toString("base64");

test("the fingerprint names the request without its images, and changes with anything that changes the work", async () => {
  const a = await png("#ff0000"), b = await png("#00ff00");
  const one = await buildFalRequest({ ...base, images: [{ b64: a }] });
  assert.equal((await buildFalRequest({ ...base, images: [{ b64: a }] })).fingerprint, one.fingerprint);
  assert.notEqual((await buildFalRequest({ ...base, images: [{ b64: b }] })).fingerprint, one.fingerprint, "another image");
  assert.notEqual((await buildFalRequest({ ...base, images: [{ b64: a }], size: "fal:1:1:2K" })).fingerprint, one.fingerprint, "another size");
  assert.notEqual((await buildFalRequest({ ...base, images: [] })).fingerprint, one.fingerprint, "another endpoint");
  assert.equal(one.endpointId, "bytedance/seedream/v5.5/edit");
  assert.ok((one.payload.image_urls as string[])[0]!.startsWith("data:image/png;base64,"));
  assert.ok(one.bodyBytes > 0);
});

test("a request that cannot be built says so before anything is sent", async () => {
  const refused = async (input: Parameters<typeof buildFalRequest>[0], code: string) => {
    await assert.rejects(buildFalRequest(input), (error: unknown) => error instanceof FalError && error.code === code && error.outcome === "failed");
  };
  await refused({ ...base, size: "fal:1:1", images: [] }, "FAL_INPUT_UNSUPPORTED");
  await refused({ ...base, images: Array.from({ length: 11 }, () => ({ b64: "AAAA" })) }, "FAL_INPUT_UNSUPPORTED");
  await refused({ ...base, images: [], maxBodyBytes: 10 }, "FAL_REQUEST_TOO_LARGE");
  await refused({ ...base, format: "gif", images: [] }, "FAL_INPUT_UNSUPPORTED");
});

test("the prepare-time check: one image, a known model, no more input images than the endpoint takes, a body that can fit", () => {
  assert.equal(falInputProblem({ model: "seedream-5-5", count: undefined, images: [] }), null);
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 1, images: ["AAAA"] }), null);
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 2, images: [] })?.code, "FAL_COUNT_UNSUPPORTED");
  assert.equal(falInputProblem({ model: "other", count: 1, images: [] })?.code, "FAL_MODEL_INVALID");
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 1, images: Array.from({ length: 11 }, () => "A") })?.code, "FAL_REF_TOO_MANY");
  // Each reference is shrunk to 1M characters before sending, so ten of them fit the body limit.
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 1, images: Array.from({ length: 10 }, () => "A".repeat(5 * 1024 * 1024)) }), null);
});
