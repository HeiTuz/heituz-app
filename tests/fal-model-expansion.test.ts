import assert from "node:assert/strict";
import { test } from "node:test";
import { FAL_IMAGE_MODELS, FAL_DEFAULT_MODEL, falEndpointFor, falProviderRefLimit } from "../lib/fal/models.ts";
import { FAL_SIZE_RULES, falSizeForModel, isFalSize, parseFalSize } from "../lib/fal/size.ts";
import { FAL_PRICE_CATALOG } from "../lib/credits/falPriceCatalog.ts";
import { buildFalRequest, type FalRequestInput } from "../lib/fal/payload.ts";
import { falInputProblem } from "../lib/fal/constraint.ts";
import { FalError } from "../lib/fal/types.ts";
import { getProvider } from "../lib/providers/registry.ts";
import { effectiveImageControls } from "../lib/modelControls.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { reconcileModel, selectImageOptions } from "../lib/engine/request/options.ts";

/** The fal lane's one model, Seedream 5.5 (fal is retired; KIE serves it): its registry, size, price and payload rows, and what it refuses. */

const ROOT = "bytedance/seedream/v5.5";
const base = { prompt: "a blue square", quality: "medium", size: "fal:1:1:1K", format: "png", images: [],
  referenceMaxB64Bytes: 1_000_000, maxBodyBytes: 6_000_000 } as const;
const request = (input: Partial<FalRequestInput> = {}) => buildFalRequest({ ...base, model: "seedream-5-5", ...input });

test("display and restore preserve any ratio, while execution stays on the model's own table", () => {
  const size = "fal:16:1:1K";
  assert.equal(isFalSize(size), true);
  assert.deepEqual(parseFalSize(size), { ratio: "16:1", tier: "1K" });
  assert.deepEqual(falSizeForModel("seedream-5-5", size), { ratio: "16:1", tier: "1K" });
  for (const retired of ["fal:19.5:9:1K", "fal:20:9:2K"]) {
    assert.equal(isFalSize(retired), true, `${retired}: the size of a retired model is still read`);
    assert.equal(falSizeForModel("seedream-5-5", retired), null, `${retired}: and not run`);
  }
  assert.equal(falSizeForModel("gpt-image-2-5-flare", size), null, "a model the lane does not have has no table");
});

test("the one fal model has matching registry, size and price rows, and is the default", () => {
  const ids = [...FAL_IMAGE_MODELS].sort();
  assert.deepEqual(ids, ["seedream-5-5"]);
  assert.deepEqual(getProvider("fal").models.map((row) => row.id).sort(), ids);
  assert.deepEqual(Object.keys(FAL_SIZE_RULES).sort(), ids);
  assert.deepEqual(FAL_PRICE_CATALOG.map((row) => row.modelId).sort(), ids);
  assert.equal(FAL_DEFAULT_MODEL, "seedream-5-5");
  assert.equal(reconcileModel("fal", undefined), FAL_DEFAULT_MODEL);
  assert.equal(reconcileModel("fal", "nano-banana-2"), "nano-banana-2", "a stored retired model is not turned into the default: planning refuses it");
  const controls = effectiveImageControls("fal", "seedream-5-5")!;
  assert.deepEqual(controls.tiers, FAL_SIZE_RULES["seedream-5-5"]!.tiers);
  assert.ok(controls.ratios!.every((ratio) => FAL_SIZE_RULES["seedream-5-5"]!.ratios.includes(ratio)), "the picker offers a subset of the size table");
});

test("the model declares its own limits and payload endpoints", async () => {
  const capability = buildServerModelCapabilities(16).capabilities.find((item) => item.lane === "fal" && item.model === "seedream-5-5");
  assert.deepEqual(capability?.referenceLimits, { image: 10, edit: 10, video: 0 }, "the cloud job's ten references");
  assert.equal(falProviderRefLimit("seedream-5-5"), 10);
  const t2i = await request();
  assert.equal(t2i.endpointId, `${ROOT}/text-to-image`);
  assert.equal(falEndpointFor("seedream-5-5", 1), `${ROOT}/edit`);
  assert.equal(t2i.payload.num_images, 1);
  assert.equal(t2i.payload.output_format, "png");
  assert.equal("image_urls" in t2i.payload, false);
  const images = Array.from({ length: 10 }, () => ({ b64: "AAAA", mime: "image/png" }));
  const edit = await request({ images });
  assert.equal(edit.endpointId, `${ROOT}/edit`);
  assert.deepEqual(edit.payload.image_urls, images.map(() => "data:image/png;base64,AAAA"));
  assert.notEqual(t2i.fingerprint, edit.fingerprint);
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 1, images: images.map((image) => image.b64) }), null);
  await assert.rejects(request({ images: [...images, images[0]!] }), (error: unknown) => error instanceof FalError && error.code === "FAL_INPUT_UNSUPPORTED");
  assert.equal(falInputProblem({ model: "seedream-5-5", count: 1, images: [...images, images[0]!].map((image) => image.b64) })?.code, "FAL_REF_TOO_MANY");
});

test("the payload fixes the billed options explicitly and has no quality, seed or enhance field", async () => {
  // Its own endpoint pair, no enhance field, no background or watermark (fal's defaults stand), the tier's pixels as {width, height}.
  assert.deepEqual((await request({ size: "fal:16:9:2K" })).payload,
    { prompt: base.prompt, image_size: { width: 2720, height: 1536 }, num_images: 1, output_format: "png" });
  assert.deepEqual((await request({ format: "jpeg" })).payload,
    { prompt: base.prompt, image_size: { width: 1024, height: 1024 }, num_images: 1, output_format: "jpeg" });
  assert.equal(effectiveImageControls("fal", "seedream-5-5")?.qualities, null);
  assert.equal(selectImageOptions("fal", "seedream-5-5", { quality: "high" }).quality, undefined);
});

test("every ratio and tier of the size table builds, unsupported controls fail before submission", async () => {
  const rule = FAL_SIZE_RULES["seedream-5-5"]!;
  for (const ratio of rule.ratios) for (const tier of rule.tiers) {
    const size = `fal:${ratio}:${tier}`;
    assert.deepEqual(falSizeForModel("seedream-5-5", size), { ratio, tier });
    const built = await request({ size });
    assert.equal(built.payload.num_images, 1);
    assert.equal(built.bodyBytes, Buffer.byteLength(JSON.stringify(built.payload)));
    assert.equal((await request({ size })).fingerprint, built.fingerprint);
  }
  for (const input of [{ size: "fal:1:1:4K" }, { format: "webp" }]) {
    await assert.rejects(request(input), (error: unknown) => error instanceof FalError && error.code === "FAL_INPUT_UNSUPPORTED");
  }
});
