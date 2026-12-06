import assert from "node:assert/strict";
import { test } from "node:test";
import { FAL_SEEDREAM_LIMITS, FAL_SEEDREAM_RATIOS, FAL_SEEDREAM55_TIERS, FAL_SIZE_RULES, FAL_TIERS, falSizeForModel, falSizeRule, parseFalSize, readFalSize, seedreamImageSize } from "../lib/fal/size.ts";
import { kieTableProblem } from "../lib/cloud/kieTask.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { effectiveImageControls } from "../lib/modelControls.ts";
import { FAL_IMAGE_MODELS } from "../lib/fal/models.ts";
import { selectImageOptions } from "../lib/engine/request/options.ts";
import { imageOptionSupport, imageRequestOptions } from "../ui/src/lib/imageOptionSupport.ts";

/**
 * The split of the fal size handling: syntax (`readFalSize`), the per-model allowlist (`FAL_SIZE_RULES`,
 * `falSizeForModel`) and the payload conversion. The lane has one model now (Seedream 5.5); the reader and the display parser
 * take any well-formed size, so the stored size of a retired model is still shown.
 */

const ratioValue = (ratio: string): number => {
  const [w, h] = ratio.split(":").map(Number) as [number, number];
  return w / h;
};

test("readFalSize reads the lane's grammar and only the grammar", () => {
  assert.deepEqual(readFalSize("fal:19.5:9:1K"), { ratio: "19.5:9", tier: "1K" });
  assert.deepEqual(readFalSize("fal:9:19.5:2K"), { ratio: "9:19.5", tier: "2K" });
  assert.deepEqual(readFalSize("fal:16:9:4K"), { ratio: "16:9", tier: "4K" });
  assert.deepEqual(readFalSize("fal:9999:1.25:2K"), { ratio: "9999:1.25", tier: "2K" });
  assert.deepEqual(readFalSize("1024x1024"), { ratio: "1:1", tier: "1K" });
  assert.deepEqual(readFalSize("2048x2048"), { ratio: "1:1", tier: "2K" });
  assert.deepEqual(readFalSize("4096x4096"), { ratio: "1:1", tier: "4K" });
  for (const bad of ["fal:0:1:1K", "fal:09:16:1K", "fal:19.50:9:1K", "fal:19.:9:1K", "fal:.5:1:1K", "fal:1:1:8K",
    "fal:1:1", "fal:1:1:1k", "kie:1:1:1K", "1536x1024", "auto", "", null, 5, "fal:-1:1:1K", "fal:12345:1:1K",
    "fal:19.125:9:1K", `fal:${"9".repeat(309)}:1:1K`, "fal:1:1:1K\n"]) {
    assert.equal(readFalSize(bad), null, String(bad));
  }
});

test("the reader and the display parser take any well-formed ratio; only the model's own table decides what runs", () => {
  assert.deepEqual(readFalSize("fal:7:3:1K"), { ratio: "7:3", tier: "1K" });
  assert.deepEqual(parseFalSize("fal:7:3:1K"), { ratio: "7:3", tier: "1K" });
  assert.deepEqual(parseFalSize("fal:20:9:1K"), { ratio: "20:9", tier: "1K" });
  assert.deepEqual(parseFalSize("fal:5:4:4K"), { ratio: "5:4", tier: "4K" });
  assert.equal(falSizeForModel("seedream-5-5", "fal:7:3:1K"), null);
});

/** The one model's row of the size table: the 16 ratios and 1K/1.5K/2K. The picker is narrower (the KIE table), the table is not, on purpose. */
const EXPECTED_ROWS: Readonly<Record<string, { ratios: readonly string[]; tiers: readonly string[] }>> = {
  "seedream-5-5": { ratios: FAL_SEEDREAM_RATIOS, tiers: ["1K", "1.5K", "2K"] },
};
const ALL_RATIOS = [...new Set([...FAL_SEEDREAM_RATIOS, "19.5:9", "20:9", "5:4"])];

test("the per-model table covers the lane's model with its own row", () => {
  assert.deepEqual([...Object.keys(FAL_SIZE_RULES)].sort(), [...FAL_IMAGE_MODELS].sort());
  assert.deepEqual(Object.keys(EXPECTED_ROWS).sort(), [...FAL_IMAGE_MODELS].sort());
  assert.deepEqual(FAL_SIZE_RULES["seedream-5-5"]!.ratios, FAL_SEEDREAM_RATIOS);
  assert.deepEqual(FAL_SIZE_RULES["seedream-5-5"]!.tiers, FAL_SEEDREAM55_TIERS);
});

test("a model takes a size only when it is in its own row", () => {
  for (const model of FAL_IMAGE_MODELS) for (const ratio of ALL_RATIOS) for (const tier of [...FAL_TIERS, "1.5K"]) {
    const size = `fal:${ratio}:${tier}`;
    const inRow = EXPECTED_ROWS[model]!.ratios.includes(ratio) && EXPECTED_ROWS[model]!.tiers.includes(tier);
    assert.deepEqual(falSizeForModel(model, size), inRow ? readFalSize(size) : null, `${model} ${size}`);
    assert.deepEqual(parseFalSize(size), readFalSize(size), `the display parser reads ${size}`);
  }
  assert.equal(falSizeForModel("seedream-5-5", "fal:19.5:9:1K"), null);
  assert.equal(falSizeForModel("seedream-5-5", "fal:1:1:4K"), null, "Seedream has no 4K tier");
  assert.deepEqual(falSizeForModel("seedream-5-5", "fal:16:1:2K"), { ratio: "16:1", tier: "2K" });
  assert.equal(falSizeForModel("seedream-x", "fal:1:1:1K"), null);
  assert.equal(falSizeRule("nope"), null);
  assert.equal(falSizeRule("__proto__"), null);
});

test("the picker's ratios are the size table's that KIE takes; tiers, format and references are KIE's, in the registry and in the UI", () => {
  const kieRatios = FAL_SEEDREAM_RATIOS.filter((ratio) => kieTableProblem({ size: `fal:${ratio}:1K` }) === null);
  const server = effectiveImageControls("fal", "seedream-5-5")!;
  const ui = imageOptionSupport("fal", "seedream-5-5").spec!;
  for (const spec of [server, ui]) {
    assert.deepEqual([...spec.ratios!].sort(), [...kieRatios].sort());
    assert.deepEqual([...spec.tiers!], ["1K", "1.5K", "2K"]);
    assert.deepEqual([...spec.formats!], ["png"]);
  }
  assert.deepEqual(ui, server, "the UI reads the same spec as the server");
  const capability = buildServerModelCapabilities(16).capabilities.find((entry) => entry.lane === "fal" && entry.model === "seedream-5-5")!;
  assert.deepEqual(capability.referenceLimits, { image: 10, edit: 10, video: 0 });
  for (const ratio of kieRatios) assert.ok(falSizeForModel("seedream-5-5", `fal:${ratio}:1K`), ratio);
  assert.equal(kieRatios.length, 8);
});

const SELECTABLE_MODELS = ["seedream-5-5"] as const;
test("the server filter and the UI filter decide the same string, and keep the legacy squares verbatim", () => {
  const sizes = ["fal:1:1:1K", "fal:21:9:4K", "fal:19.5:9:1K", "fal:7:3:1K", "1024x1024", "2048x2048", "4096x4096",
    "1536x1024", "auto", "kie:1:1:1K", "fal:1:1"];
  // The UI offers only Seedream 5.5 now (fal is retired): any other model id resolves to it there, so only it is compared.
  for (const model of SELECTABLE_MODELS) for (const size of sizes) {
    assert.equal(selectImageOptions("fal", model, { size }).size, imageRequestOptions("fal", model, { size }).size,
      `${model} ${size}`);
  }
  // The legacy squares stay verbatim wherever the model has their tier (1:1 at 1K and 2K; Seedream has no 4K).
  for (const size of ["1024x1024", "2048x2048", "4096x4096"]) for (const model of SELECTABLE_MODELS) {
    const kept = EXPECTED_ROWS[model]!.tiers.includes(readFalSize(size)!.tier) ? size : undefined;
    assert.equal(selectImageOptions("fal", model, { size }).size, kept, `server ${kept ? "keeps" : "drops"} ${size} for ${model}`);
    assert.equal(imageRequestOptions("fal", model, { size }).size, kept, `ui ${kept ? "keeps" : "drops"} ${size} for ${model}`);
  }
  for (const size of ["1536x1024", "auto"]) for (const model of FAL_IMAGE_MODELS) {
    assert.equal(selectImageOptions("fal", model, { size }).size, undefined, `server drops ${size}`);
    assert.equal(imageRequestOptions("fal", model, { size }).size, undefined, `ui drops ${size}`);
  }
  for (const model of FAL_IMAGE_MODELS) {
    const kept = EXPECTED_ROWS[model]!.ratios.includes("19.5:9") ? "fal:19.5:9:1K" : undefined;
    assert.equal(selectImageOptions("fal", model, { size: "fal:19.5:9:1K" }).size, kept, `server 19.5:9 for ${model}`);
    if (!(SELECTABLE_MODELS as readonly string[]).includes(model)) continue;
    assert.equal(imageRequestOptions("fal", model, { size: "fal:19.5:9:1K" }).size, kept, `ui 19.5:9 for ${model}`);
  }
});

test("seedream's pixels sit in the model's range, stay multiples of 16 and keep the ratio", () => {
  const ratios = ["1:1", "16:9", "9:16", "21:9", "4:1", "1:4", "8:1", "1:8", "16:1", "1:16", "19.5:9"];
  for (const ratio of ratios) for (const tier of ["1K", "2K"] as const) {
    const { width, height } = seedreamImageSize(ratio, tier);
    const where = `${ratio} ${tier} -> ${width}x${height}`;
    assert.equal(width % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.equal(height % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.ok(width * height >= FAL_SEEDREAM_LIMITS.minPixels && width * height <= FAL_SEEDREAM_LIMITS.maxPixels, where);
    assert.ok(Math.max(width, height) / Math.min(width, height) <= FAL_SEEDREAM_LIMITS.maxAspect, where);
    assert.ok(Math.abs(width / height - ratioValue(ratio)) / ratioValue(ratio) < 0.06, where);
  }
  assert.deepEqual(seedreamImageSize("1:1", "1K"), { width: 1024, height: 1024 });
  assert.deepEqual(seedreamImageSize("1:1", "2K"), { width: 2048, height: 2048 });
  assert.throws(() => seedreamImageSize("17:1", "1K"), RangeError);
  assert.throws(() => seedreamImageSize("1:17", "2K"), RangeError);
  assert.throws(() => seedreamImageSize(`${"9".repeat(309)}:${"9".repeat(309)}`, "1K"), RangeError, "a ratio that is not a finite number");
});

test("1.5K is Seedream 5.5's tier", () => {
  assert.notEqual(falSizeForModel("seedream-5-5", "fal:1:1:1.5K"), null);
  assert.deepEqual(readFalSize("fal:3:4:1.5K"), { ratio: "3:4", tier: "1.5K" });
  for (const bad of ["fal:1:1:1.5k", "fal:1:1:1.50K", "fal:1:1:15K"]) assert.equal(readFalSize(bad), null, bad);
});

test("Seedream 5.5 at 1.5K is a multiple of 16, inside the model's limits and under the 2,610,000-pixel price line at every ratio", () => {
  for (const ratio of FAL_SEEDREAM_RATIOS) {
    const { width, height } = seedreamImageSize(ratio, "1.5K");
    const where = `${ratio} 1.5K -> ${width}x${height}`;
    assert.equal(width % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.equal(height % FAL_SEEDREAM_LIMITS.multipleOf, 0, where);
    assert.ok(width * height >= FAL_SEEDREAM_LIMITS.minPixels && width * height <= 2_610_000, where);
    assert.ok(Math.max(width, height) / Math.min(width, height) <= FAL_SEEDREAM_LIMITS.maxAspect, where);
    assert.ok(Math.abs(width / height - ratioValue(ratio)) / ratioValue(ratio) < 0.06, where);
  }
  assert.deepEqual(seedreamImageSize("1:1", "1.5K"), { width: 1536, height: 1536 });
  assert.deepEqual(seedreamImageSize("3:4", "1.5K"), { width: 1328, height: 1776 });
});
