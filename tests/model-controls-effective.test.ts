import { test } from "node:test";
import assert from "node:assert/strict";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { effectiveImageControls, normalizeStepQuality } from "../lib/modelControls.ts";
import { selectImageOptions } from "../lib/engine/request/options.ts";
import { imageRequestOptions } from "../ui/src/lib/imageOptionSupport.ts";

/**
 * One spec drives every layer: the capability document's
 * `controls` (minus referenceLimits), the server's `selectImageOptions` filter, the UI's `imageRequestOptions` filter and the
 * node step's `normalizeStepQuality` must all agree on what quality/format values a model takes. UI comparison reads the same
 * pure function the renderer uses (tests/fal-size-split.test.ts imports UI modules the same way).
 */

const list = buildServerModelCapabilities(5);
const imageEntries = list.capabilities.filter((entry) => entry.kind === "image");
const label = (entry: { lane: string; model: string; renderer?: string | null }) => `${entry.lane}/${entry.model}/${String(entry.renderer)}`;

// fal is retired: the UI offers Seedream 5.5 only and resolves any other fal model to it, so the UI filter is compared for the models it still shows.
const uiShows = (entry: { lane: string; model: string }) => entry.lane !== "fal" || entry.model === "seedream-5-5";

const QUALITY_CANDIDATES = ["low", "medium", "high", "auto", "xhigh", "max", "bogus"] as const;
const FORMAT_CANDIDATES = ["png", "jpeg", "webp", "gif"] as const;

const specQualities = (entry: { lane: string; model: string; renderer?: string | null }) =>
  effectiveImageControls(entry.lane, entry.model, entry.renderer ?? undefined)?.qualities ?? null;
const specFormats = (entry: { lane: string; model: string; renderer?: string | null }) =>
  effectiveImageControls(entry.lane, entry.model, entry.renderer ?? undefined)?.formats ?? null;
const keptQuality = (qualities: readonly string[], candidate: string) =>
  qualities.includes(candidate) ? candidate : "medium";

test("effectiveImageControls equals the capability controls minus referenceLimits, for every image entry", () => {
  for (const entry of imageEntries) {
    const resolved = effectiveImageControls(entry.lane, entry.model, entry.renderer ?? undefined);
    assert.ok(resolved, `${label(entry)} must resolve`);
    const { referenceLimits: _dropped, ...controlsWithoutLimits } = entry.controls;
    assert.deepEqual(resolved, controlsWithoutLimits, label(entry));
  }
});

test("quality: server filter, UI filter and node step all follow one spec", () => {
  for (const entry of imageEntries) {
    const qualities = specQualities(entry);
    const takesQualityField = (entry as { options?: { fields?: readonly string[] } }).options?.fields?.includes("quality") === true;
    // The renderer is an input value on the API lane: both filters resolve the renderer-specific spec from it,
    // so it is passed to every layer exactly as a request would carry it.
    const rendererValues = entry.lane === "api" && entry.renderer ? { imageToolModel: entry.renderer } : {};
    for (const candidate of QUALITY_CANDIDATES) {
      const server = selectImageOptions(entry.lane, entry.model, { quality: candidate, ...rendererValues });
      const ui = imageRequestOptions(entry.lane as never, entry.model, { quality: candidate, ...rendererValues } as never);
      const step = normalizeStepQuality({ provider: entry.lane, model: entry.model, quality: candidate, imageToolModel: entry.renderer ?? undefined });
      // The node step always carries a quality (default medium). On a lane with no quality field the step keeps the
      // generic rule (normalizeOAuthParams: low/medium/high pass, anything else defaults), not the spec's null.
      if (!takesQualityField) {
        const generic = (candidate === "low" || candidate === "medium" || candidate === "high") ? candidate : "medium";
        assert.deepEqual(step.quality, generic, `${label(entry)} normalizeStepQuality(${candidate})`);
      } else {
        assert.deepEqual(step.quality, qualities ? keptQuality(qualities, candidate) : "medium",
          `${label(entry)} normalizeStepQuality(${candidate})`);
      }
      if (!takesQualityField || qualities === null) {
        // The lane takes no quality field, or the model's spec says qualities: null: no quality key in the filtered request.
        assert.equal("quality" in server, false, `${label(entry)} server quality ${candidate}`);
        if (uiShows(entry)) assert.equal("quality" in ui, false, `${label(entry)} UI quality ${candidate}`);
      } else {
        const expected = keptQuality(qualities, candidate);
        assert.equal(server.quality, expected, `${label(entry)} server quality ${candidate}`);
        if (uiShows(entry)) assert.equal(ui.quality, expected, `${label(entry)} UI quality ${candidate}`);
      }
    }
  }
});

test("format: server filter, UI filter and node step all follow one spec", () => {
  for (const entry of imageEntries) {
    const formats = specFormats(entry);
    const takesFormatField = (entry as { options?: { fields?: readonly string[] } }).options?.fields?.includes("format") === true;
    for (const candidate of FORMAT_CANDIDATES) {
      const server = selectImageOptions(entry.lane, entry.model, { format: candidate });
      const ui = imageRequestOptions(entry.lane as never, entry.model, { format: candidate as never });
      if (!takesFormatField || formats === null) {
        // No format field on the lane, or the spec says formats: null: the format key disappears entirely.
        assert.equal("format" in server, false, `${label(entry)} server format ${candidate}`);
        if (uiShows(entry)) assert.equal("format" in ui, false, `${label(entry)} UI format ${candidate}`);
      } else {
        const expected = formats.includes(candidate) ? candidate : undefined;
        assert.equal(server.format, expected, `${label(entry)} server format ${candidate}`);
        if (uiShows(entry)) assert.equal(ui.format, expected, `${label(entry)} UI format ${candidate}`);
      }
    }
  }
});

test("fal/seedream-5-5 takes no quality: the key is absent and the step quality is medium", () => {
  const spec = effectiveImageControls("fal", "seedream-5-5");
  assert.ok(spec);
  assert.equal(spec.qualities, null, "G3: seedream-5-5 takes no quality");
  for (const candidate of QUALITY_CANDIDATES) {
    assert.equal("quality" in selectImageOptions("fal", "seedream-5-5", { quality: candidate }), false, `server ${candidate}`);
    assert.equal("quality" in imageRequestOptions("fal", "seedream-5-5", { quality: candidate as never }), false, `UI ${candidate}`);
    assert.equal(normalizeStepQuality({ provider: "fal", model: "seedream-5-5", quality: candidate }).quality, "medium", `step ${candidate}`);
  }
});

test("a fal model the lane no longer has has no controls", () => {
  assert.equal(effectiveImageControls("fal", "gpt-image-2-5-flare"), null);
});

test("grok account models keep low/medium/high like grok-api and turn auto into medium", () => {
  for (const model of ["grok-imagine-image-2.0", "grok-imagine-image"]) {
    assert.deepEqual(effectiveImageControls("grok", model)!.qualities, ["low", "medium", "high"], `grok/${model}`);
    for (const quality of ["low", "medium", "high"] as const) {
      assert.equal(normalizeStepQuality({ provider: "grok", model, quality }).quality, quality, `grok/${model} ${quality} kept`);
    }
    assert.equal(normalizeStepQuality({ provider: "grok", model }).quality, "medium", `grok/${model} none->medium`);
    assert.equal(normalizeStepQuality({ provider: "grok", model, quality: "auto" }).quality, "medium", `grok/${model} auto->medium`);
    assert.equal(normalizeStepQuality({ provider: "grok", model, quality: "max" }).quality, "medium", `grok/${model} max->medium`);
    const api = effectiveImageControls("grok-api", model);
    assert.deepEqual(api!.qualities, ["low", "medium", "high"], `grok-api/${model}`);
    assert.equal(normalizeStepQuality({ provider: "grok-api", model, quality: "auto" }).quality, "medium", `grok-api/${model} auto->medium`);
    assert.equal(normalizeStepQuality({ provider: "grok-api", model, quality: "high" }).quality, "high", `grok-api/${model} high kept`);
  }
});

test("api lane image tool models take xhigh and max", () => {
  for (const renderer of ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare"] as const) {
    const spec = effectiveImageControls("api", "gpt-5.6-luna", renderer);
    assert.ok(spec, renderer);
    assert.ok(spec!.qualities!.includes("xhigh"), `${renderer} xhigh`);
    assert.ok(spec!.qualities!.includes("max"), `${renderer} max`);
  }
});
