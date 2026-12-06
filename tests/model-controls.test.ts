import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ModelControlSpecSchema, controlOverrideIssues, controlValueIssues, laneControlsFor, resolveModelControls,
  type LaneControls, type ModelControlSpec,
} from "../shared/capability/controls.ts";

/**
 * The model control spec itself: what a lane states, how a model's
 * restatement is resolved against it, and which restatements and requested values are refused. These cases pin the rules the
 * parity tests then read out of the running request path.
 */

const limits = { image: 2, edit: 3, video: 0 };

/** A lane with every key set, plus one renderer that restates a list and the mask. */
const lane: LaneControls = {
  base: {
    ratios: ["1:1", "16:9"], tiers: ["1K", "2K"], qualities: ["low", "medium", "high"], seed: false,
    formats: ["png"], mask: "guide", promptMaxChars: 1_000, advanced: ["moderation"],
  },
  byRenderer: {
    "renderer-a": { qualities: ["low", "high", "max"], mask: "native" },
    "renderer-b": { ratios: null },
  },
};

test("a key the model leaves out follows the lane, for that renderer", () => {
  const resolved = resolveModelControls(lane, undefined, null, limits);
  assert.deepEqual(resolved, { ...lane.base, referenceLimits: limits });
  const partial = resolveModelControls(lane, { seed: true }, null, limits);
  assert.deepEqual(partial, { ...lane.base, seed: true, referenceLimits: limits }, "one stated key, the rest from the lane");
  const empty = resolveModelControls(lane, {}, null, limits);
  assert.deepEqual(empty, { ...lane.base, referenceLimits: limits }, "an object with no key of its own states nothing");
});

test("a key the model sets to null stays null however the lane states it", () => {
  for (const key of ["ratios", "tiers", "qualities", "formats"] as const) {
    assert.notEqual(lane.base[key], null, `${key} is set by the lane for this case to mean anything`);
    const resolved = resolveModelControls(lane, { [key]: null }, null, limits);
    assert.equal(resolved[key], null, key);
    assert.deepEqual(resolveModelControls(lane, undefined, null, limits)[key], lane.base[key]);
  }
});

test("a prompt cap a model states can only lower the lane's, and null keeps the lane's", () => {
  assert.equal(resolveModelControls(lane, { promptMaxChars: null }, null, limits).promptMaxChars, lane.base.promptMaxChars, "null is not a value here: the lane's cap stands");
  assert.equal(resolveModelControls(lane, { promptMaxChars: 500 }, null, limits).promptMaxChars, 500, "below the lane's cap: the model's own");
  assert.equal(resolveModelControls(lane, { promptMaxChars: 5_000 }, null, limits).promptMaxChars, lane.base.promptMaxChars, "above the lane's cap: the lower one holds");
});

test("a falsy value the model states is a value: false and an empty list overwrite the lane", () => {
  const seeded: LaneControls = { base: { ...lane.base, seed: true } };
  assert.equal(resolveModelControls(seeded, { seed: false }, null, limits).seed, false);
  assert.deepEqual(resolveModelControls(lane, { advanced: [] }, null, limits).advanced, [], "a model with no folded-away options");
  assert.deepEqual(resolveModelControls(lane, { ratios: ["1:1"] }, null, limits).ratios, ["1:1"]);
});

test("byRenderer layers over the base for its renderer, and an unknown renderer is the base", () => {
  const a = resolveModelControls(lane, undefined, "renderer-a", limits);
  assert.deepEqual(a.qualities, ["low", "high", "max"]);
  assert.equal(a.mask, "native");
  assert.deepEqual(a.ratios, lane.base.ratios, "a key the renderer does not state is still the base's");
  const b = resolveModelControls(lane, undefined, "renderer-b", limits);
  assert.equal(b.ratios, null);
  assert.deepEqual(b.qualities, lane.base.qualities);
  for (const renderer of [null, undefined, "renderer-unknown"]) {
    assert.deepEqual(resolveModelControls(lane, undefined, renderer, limits), { ...lane.base, referenceLimits: limits }, String(renderer));
  }
  assert.deepEqual(laneControlsFor(lane, "renderer-unknown"), lane.base);
});

test("a model's own byRenderer restatement wins over the lane's, and only for its renderer", () => {
  const override = { qualities: ["low"], byRenderer: { "renderer-a": { qualities: ["medium", "high"], seed: true } } };
  const a = resolveModelControls(lane, override, "renderer-a", limits);
  assert.deepEqual(a.qualities, ["medium", "high"], "the model's renderer value wins over its own plain value");
  assert.equal(a.seed, true);
  const other = resolveModelControls(lane, override, "renderer-unknown", limits);
  assert.deepEqual(other.qualities, ["low"], "a renderer the model does not name keeps the model's plain value");
  assert.equal(other.seed, false, "and the lane's seed");
  assert.equal(resolveModelControls(lane, override, null, limits).seed, false, "no renderer: the model's plain value only");
});

test("the resolved spec never shares an array with its inputs", () => {
  const resolved = resolveModelControls(lane, undefined, "renderer-a", limits);
  assert.notEqual(resolved.ratios, lane.base.ratios);
  assert.notEqual(resolved.qualities, lane.byRenderer!["renderer-a"]!.qualities);
  const own = ["2:1"];
  const fromOverride = resolveModelControls(lane, { ratios: own }, null, limits);
  assert.deepEqual(fromOverride.ratios, own);
  assert.notEqual(fromOverride.ratios, own, "a caller cannot mutate a resolved spec through the array it passed");
  const first = resolveModelControls(lane, undefined, null, limits);
  first.ratios!.push("mutated");
  assert.deepEqual(resolveModelControls(lane, undefined, null, limits).ratios, lane.base.ratios, "and not through a previous result");
  assert.notEqual(resolveModelControls(lane, undefined, null, limits).referenceLimits, limits);
});

test("controlOverrideIssues names every unsound restatement and nothing else", () => {
  assert.deepEqual(controlOverrideIssues({}), [], "no restatement at all is sound");
  assert.deepEqual(controlOverrideIssues({
    ratios: ["1:1", "16:9"], tiers: ["1K"], qualities: ["low", "high"], formats: ["png"],
    seed: true, mask: "native", referenceLimits: { image: 4, edit: 10 }, promptMaxChars: 20_000, advanced: ["moderation"],
  }), []);
  assert.deepEqual(controlOverrideIssues({ promptMaxChars: null, referenceLimits: { image: 0 } }), []);
  for (const key of ["ratios", "tiers", "qualities", "formats"] as const) {
    assert.deepEqual(controlOverrideIssues({ [key]: [] }), [`${key}: empty list (use null for "not taken")`], key);
    assert.deepEqual(controlOverrideIssues({ [key]: ["a", "a"] }), [`${key}: duplicate values`], key);
  }
  assert.deepEqual(controlOverrideIssues({ advanced: ["moderation", "moderation"] }), ["advanced: duplicate values"]);
  assert.deepEqual(controlOverrideIssues({ mask: "sidecar" as never }), ["mask: unknown mode"]);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(controlOverrideIssues({ promptMaxChars: bad }), ["promptMaxChars: not a positive integer"], String(bad));
  }
  assert.deepEqual(controlOverrideIssues({ referenceLimits: { image: -1 } }), ["referenceLimits.image: not a non-negative integer"]);
  assert.deepEqual(controlOverrideIssues({ referenceLimits: { edit: 1.5 } }), ["referenceLimits.edit: not a non-negative integer"]);
  assert.deepEqual(controlOverrideIssues({ ratios: [], promptMaxChars: 0 }),
    ['ratios: empty list (use null for "not taken")', "promptMaxChars: not a positive integer"], "every problem is reported, not just the first");
});

test("a byRenderer restatement is checked like the model's own, and named by its renderer", () => {
  assert.deepEqual(controlOverrideIssues({ byRenderer: { "renderer-a": { qualities: ["low", "high"] } } }), []);
  assert.deepEqual(controlOverrideIssues({ byRenderer: { "renderer-a": { qualities: [] } } }),
    ["byRenderer.renderer-a.qualities: empty list (use null for \"not taken\")"]);
  assert.deepEqual(controlOverrideIssues({ ratios: [], byRenderer: { "renderer-a": { mask: "sidecar" as never } } }),
    ["byRenderer.renderer-a.mask: unknown mode", 'ratios: empty list (use null for "not taken")'], "the renderer's problems come first, and the model's own are still reported");
});

const spec = (over: Partial<ModelControlSpec> = {}): ModelControlSpec => ({
  ratios: ["1:1", "16:9"], tiers: ["1K", "2K"], qualities: ["low", "medium", "high"], seed: true,
  formats: ["png", "jpeg"], mask: "native", referenceLimits: limits, promptMaxChars: 1_000, advanced: ["moderation"], ...over,
});

test("controlValueIssues rejects every named value outside the spec, and nothing absent", () => {
  assert.deepEqual(controlValueIssues(spec(), {}), [], "a request that names no value is never outside one");
  assert.deepEqual(controlValueIssues(spec(), { quality: "high", format: "png", ratio: "1:1", tier: "2K", seed: 7, promptLength: 1_000 }), []);
  assert.deepEqual(controlValueIssues(spec(), { quality: "ultra" }), ["quality"]);
  assert.deepEqual(controlValueIssues(spec(), { format: "gif" }), ["format"]);
  assert.deepEqual(controlValueIssues(spec(), { ratio: "7:3" }), ["ratio"]);
  assert.deepEqual(controlValueIssues(spec(), { tier: "8K" }), ["tier"]);
  assert.deepEqual(controlValueIssues(spec(), { quality: "ultra", tier: "8K" }), ["quality", "tier"], "in the spec's key order");
});

test("a null list takes no value at all, and a null prompt cap lets any length through", () => {
  const noQualities = spec({ qualities: null, formats: null, ratios: null, tiers: null });
  assert.deepEqual(controlValueIssues(noQualities, { quality: "low", format: "png", ratio: "1:1", tier: "1K" }),
    ["quality", "format", "ratio", "tier"], "the value is inside the lane's own list but the model does not take it");
  const noCap = spec({ promptMaxChars: null });
  assert.deepEqual(controlValueIssues(noCap, { promptLength: 10_000_000 }), []);
});

test("the prompt cap is inclusive at its own limit and exclusive one above", () => {
  assert.deepEqual(controlValueIssues(spec({ promptMaxChars: 1_000 }), { promptLength: 1_000 }), []);
  assert.deepEqual(controlValueIssues(spec({ promptMaxChars: 1_000 }), { promptLength: 1_001 }), ["promptLength"]);
  assert.deepEqual(controlValueIssues(spec({ promptMaxChars: 1_000 }), { promptLength: 999 }), []);
});

test("a seed is refused only where the spec does not carry one", () => {
  assert.deepEqual(controlValueIssues(spec({ seed: true }), { seed: 0 }), [], "seed 0 is a seed");
  assert.deepEqual(controlValueIssues(spec({ seed: false }), { seed: 0 }), ["seed"]);
  assert.deepEqual(controlValueIssues(spec({ seed: false }), { seed: 42 }), ["seed"]);
  assert.deepEqual(controlValueIssues(spec({ seed: false }), {}), [], "no seed named, nothing to refuse");
});

test("the control spec schema refuses a listed control with no value in it", () => {
  const base = spec();
  assert.ok(ModelControlSpecSchema.safeParse(base).success);
  for (const key of ["ratios", "tiers", "qualities", "formats"] as const) {
    assert.equal(ModelControlSpecSchema.safeParse({ ...base, [key]: [] }).success, false, key);
    assert.ok(ModelControlSpecSchema.safeParse({ ...base, [key]: null }).success, `${key} may be null`);
  }
  assert.equal(ModelControlSpecSchema.safeParse({ ...base, mask: "sidecar" }).success, false);
  assert.equal(ModelControlSpecSchema.safeParse({ ...base, promptMaxChars: 0 }).success, false);
  assert.equal(ModelControlSpecSchema.safeParse({ ...base, advanced: [""] }).success, false, "an entry still needs a name");
  assert.ok(ModelControlSpecSchema.safeParse({ ...base, advanced: [], promptMaxChars: null }).success,
    "an empty advanced list means no folded-away options, not a control with no value in it");
});
