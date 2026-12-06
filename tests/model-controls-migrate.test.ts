import test from "node:test";
import assert from "node:assert/strict";
import { migrateOptionValues, type MigratableValues, type MigrationChange } from "../shared/capability/migrate.ts";
import type { OptionControls } from "../shared/capability/controlTypes.ts";
import { effectiveImageControls } from "../lib/modelControls.ts";

/**
 * Carrying option values across an explicit model change. The
 * interesting cases are the ones the rule has to decide: a quality the new model does not take, a ratio that is not in the new
 * list, a tier that has to come down, and a KIE size whose background suffix must survive the trip. The specs come from the real
 * table (`effectiveImageControls`) and from lists written out here, so the rule is pinned both against today's models and apart
 * from them.
 */

/** A spec with everything the lane keys need; the caller states only what the case is about. */
function spec(over: Partial<OptionControls>): OptionControls {
  return {
    ratios: null, tiers: null, qualities: null, seed: false, formats: null, mask: "none",
    promptMaxChars: 10_000, advanced: [], ...over,
  };
}

const generic = spec({ qualities: ["low", "medium", "high"], formats: ["png", "jpeg", "webp"] });

test("a value the new spec already takes is left alone, with no change reported", () => {
  const result = migrateOptionValues(generic, generic, { quality: "high", format: "jpeg" });
  assert.deepEqual(result, { values: { quality: "high", format: "jpeg" }, changes: [] });
});

test("a key that is absent stays absent: no value is invented", () => {
  const result = migrateOptionValues(generic, generic, { quality: "high" });
  assert.deepEqual(result, { values: { quality: "high" }, changes: [] });
  assert.equal("format" in result.values, false);
  assert.equal("size" in result.values, false);
});

test("an unknown spec on either side (null) keeps the values as they are", () => {
  const values: MigratableValues = { quality: "xhigh", size: "fal:5:4:4K" };
  assert.deepEqual(migrateOptionValues(null, generic, values), { values: { quality: "xhigh", size: "fal:5:4:4K" }, changes: [] });
  assert.deepEqual(migrateOptionValues(generic, null, values), { values: { quality: "xhigh", size: "fal:5:4:4K" }, changes: [] });
});

test("a quality steps down to the highest one the new list has at or below it", () => {
  const wide = spec({ qualities: ["low", "medium", "high", "xhigh", "max"] });
  const narrow = spec({ qualities: ["low", "medium", "high"] });
  assert.deepEqual(migrateOptionValues(wide, narrow, { quality: "xhigh" }), {
    values: { quality: "high" },
    changes: [{ field: "quality", from: "xhigh", to: "high" }],
  });
  // high is not in ["low", "medium"], so it lands on medium rather than climbing to the top.
  assert.deepEqual(migrateOptionValues(generic, spec({ qualities: ["low", "medium"] }), { quality: "high" }), {
    values: { quality: "medium" },
    changes: [{ field: "quality", from: "high", to: "medium" }],
  });
});

test("a quality with nothing at or below it falls to the new list's lowest, not its first", () => {
  // ["high", "medium"] is written high-first; lowest by rank is still medium.
  assert.deepEqual(migrateOptionValues(generic, spec({ qualities: ["high", "medium"] }), { quality: "low" }), {
    values: { quality: "medium" },
    changes: [{ field: "quality", from: "low", to: "medium" }],
  });
});

test("a quality the order does not know (auto) settles on medium, or the first entry without one", () => {
  assert.deepEqual(migrateOptionValues(generic, spec({ qualities: ["low", "medium", "high"] }), { quality: "auto" }), {
    values: { quality: "medium" },
    changes: [{ field: "quality", from: "auto", to: "medium" }],
  });
  assert.deepEqual(migrateOptionValues(generic, spec({ qualities: ["low", "high"] }), { quality: "auto" }), {
    values: { quality: "low" },
    changes: [{ field: "quality", from: "auto", to: "low" }],
  });
});

test("a model that takes no quality drops the key and reports the drop", () => {
  const result = migrateOptionValues(generic, spec({ qualities: null }), { quality: "high" });
  assert.equal("quality" in result.values, false);
  assert.deepEqual(result.changes, [{ field: "quality", from: "high", to: null }]);
});

test("a format the list lacks becomes png, or the first entry when png is not offered", () => {
  assert.deepEqual(migrateOptionValues(generic, spec({ formats: ["png"] }), { format: "webp" }), {
    values: { format: "png" },
    changes: [{ field: "format", from: "webp", to: "png" }],
  });
  assert.deepEqual(migrateOptionValues(generic, spec({ formats: ["webp", "jpeg"] }), { format: "png" }), {
    values: { format: "webp" },
    changes: [{ field: "format", from: "png", to: "webp" }],
  });
});

test("a model that takes no format drops the key and reports the drop", () => {
  const result = migrateOptionValues(generic, spec({ formats: null }), { format: "jpeg" });
  assert.equal("format" in result.values, false);
  assert.deepEqual(result.changes, [{ field: "format", from: "jpeg", to: null }]);
});

test("a size whose ratio and tier are both still offered does not move", () => {
  const keeper = spec({ ratios: ["5:4", "16:9"], tiers: ["1K", "2K", "4K"] });
  const result = migrateOptionValues(keeper, keeper, { size: "fal:5:4:4K" });
  assert.deepEqual(result, { values: { size: "fal:5:4:4K" }, changes: [] });
});

test("a ratio not in the new list moves to the closest one, by log distance", () => {
  // 5:4 = 1.25; |log(1.25/1:1)| = 0.223, |log(1.25/4:3)| = 0.0645 -> 4:3 wins.
  const result = migrateOptionValues(spec({}), spec({ ratios: ["1:1", "4:3", "16:9"] }), { size: "fal:5:4:1K" });
  assert.deepEqual(result, {
    values: { size: "fal:4:3:1K" },
    changes: [{ field: "ratio", from: "5:4", to: "4:3" }],
  });
});

test("a ratio tie goes to the entry the new list names first", () => {
  const target = 1; // 1:1
  const first = Math.abs(Math.log(target / (2 / 1)));
  const second = Math.abs(Math.log(target / (1 / 2)));
  assert.equal(first, second, "2:1 and 1:2 sit at the same distance from 1:1, so the case is a real tie");
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: ["2:1", "1:2"] }), { size: "fal:1:1:1K" }), {
    values: { size: "fal:2:1:1K" },
    changes: [{ field: "ratio", from: "1:1", to: "2:1" }],
  });
});

test("a non-numeric ratio (auto) the new list does not take falls back to 1:1, else the first entry", () => {
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: ["4:3", "1:1"] }), { size: "grok:auto:2k" }), {
    values: { size: "grok:1:1:2k" },
    changes: [{ field: "ratio", from: "auto", to: "1:1" }],
  });
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: ["4:3", "3:4"] }), { size: "grok:auto:2k" }), {
    values: { size: "grok:4:3:2k" },
    changes: [{ field: "ratio", from: "auto", to: "4:3" }],
  });
});

test("a non-numeric entry in the new list is no candidate for a numeric ratio", () => {
  // Only 4:3 is numeric; auto is skipped even though it would otherwise be first.
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: ["auto", "4:3"] }), { size: "fal:5:4:1K" }), {
    values: { size: "fal:4:3:1K" },
    changes: [{ field: "ratio", from: "5:4", to: "4:3" }],
  });
});

test("a tier steps down to the highest size at or below it, and to the smallest when there is none", () => {
  const keeper = spec({ ratios: ["1:1"] });
  assert.deepEqual(migrateOptionValues(keeper, spec({ ratios: ["1:1"], tiers: ["1K", "2K"] }), { size: "fal:1:1:4K" }), {
    values: { size: "fal:1:1:2K" },
    changes: [{ field: "tier", from: "4K", to: "2K" }],
  });
  assert.deepEqual(migrateOptionValues(keeper, spec({ ratios: ["1:1"], tiers: ["1k", "2k"] }), { size: "fal:1:1:1.5k" }), {
    values: { size: "fal:1:1:1k" },
    changes: [{ field: "tier", from: "1.5k", to: "1k" }],
  });
  // Nothing at or below 1K in ["2K", "4K"], so the smallest wins.
  assert.deepEqual(migrateOptionValues(keeper, spec({ ratios: ["1:1"], tiers: ["2K", "4K"] }), { size: "fal:1:1:1K" }), {
    values: { size: "fal:1:1:2K" },
    changes: [{ field: "tier", from: "1K", to: "2K" }],
  });
});

test("a tier the new list spells differently keeps the size and reports no move", () => {
  const result = migrateOptionValues(spec({}), spec({ tiers: ["1k", "2k", "4k"] }), { size: "fal:1:1:4K" });
  assert.deepEqual(result, { values: { size: "fal:1:1:4k" }, changes: [] });
});

test("a size keeps its prefix and its KIE background suffix", () => {
  const to = spec({ ratios: ["1:1", "4:3", "16:9"], tiers: ["1K", "2K"] });
  assert.deepEqual(migrateOptionValues(spec({}), to, { size: "kie:5:4:4K:transparent" }), {
    values: { size: "kie:4:3:2K:transparent" },
    changes: [
      { field: "ratio", from: "5:4", to: "4:3" },
      { field: "tier", from: "4K", to: "2K" },
    ],
  });
  // kie-sunburst's prefix is [a-z-]+ too.
  assert.deepEqual(migrateOptionValues(spec({}), to, { size: "kie-sunburst:5:4:4K:opaque" }), {
    values: { size: "kie-sunburst:4:3:2K:opaque" },
    changes: [
      { field: "ratio", from: "5:4", to: "4:3" },
      { field: "tier", from: "4K", to: "2K" },
    ],
  });
});

test("a size the rule cannot read is left as it is", () => {
  const to = spec({ ratios: ["1:1"], tiers: ["1K", "2K"] });
  for (const size of ["1024x1024", "auto", "fal:1:1", ":1:1:2K", "1:1:2K"]) {
    assert.deepEqual(migrateOptionValues(spec({}), to, { size }), { values: { size }, changes: [] }, `${size} does not parse`);
  }
});

test("a spec with no ratio or tier list leaves the size alone", () => {
  const size = "fal:5:4:4K";
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: null, tiers: null }), { size }), { values: { size }, changes: [] });
  // A null ratio keeps the ratio while the tier still moves.
  assert.deepEqual(migrateOptionValues(spec({}), spec({ ratios: null, tiers: ["1K", "2K"] }), { size }), {
    values: { size: "fal:5:4:2K" },
    changes: [{ field: "tier", from: "4K", to: "2K" }],
  });
});

test("the input is not touched and the same input gives the same output twice", () => {
  const from = spec({ qualities: ["low", "medium", "high"] });
  const to = spec({ ratios: ["1:1", "4:3"], tiers: ["1K", "2K"] });
  Object.freeze(from);
  Object.freeze(to);
  const values: MigratableValues = Object.freeze({ quality: "high", format: "jpeg", size: "fal:5:4:4K" });
  const first = migrateOptionValues(from, to, values);
  const second = migrateOptionValues(from, to, values);
  assert.deepEqual(first, second);
  assert.deepEqual(values, { quality: "high", format: "jpeg", size: "fal:5:4:4K" });
  assert.notEqual(first.values, values);
  // `to` takes no quality or format, so both are dropped; the size moves once.
  assert.deepEqual(first.values, { size: "fal:4:3:2K" });
  const fields: MigrationChange[] = first.changes;
  assert.deepEqual(fields, [
    { field: "quality", from: "high", to: null },
    { field: "format", from: "jpeg", to: null },
    { field: "ratio", from: "5:4", to: "4:3" },
    { field: "tier", from: "4K", to: "2K" },
  ]);
});

// ── Against the real spec table (lib/modelControls.ts) ──────────────────────────────────

test("a model with qualities -> seedream-5-5: the quality is dropped, and a format, ratio or tier it does not offer moves to one it does (G3)", () => {
  const seedream = effectiveImageControls("fal", "seedream-5-5");
  assert.ok(seedream, "the one fal model resolves");
  assert.deepEqual(seedream.qualities, null, "seedream-5-5 takes no quality (G3)");
  const withQuality = spec({ qualities: ["low", "medium", "high"], formats: ["png", "jpeg", "webp"], ratios: ["1:1", "5:4"], tiers: ["1K", "4K"] });
  const result = migrateOptionValues(withQuality, seedream, { quality: "high", format: "jpeg", size: "fal:5:4:4K" });
  assert.deepEqual(result, {
    values: { format: "png", size: "fal:4:3:2K" },
    changes: [{ field: "quality", from: "high", to: null }, { field: "format", from: "jpeg", to: "png" },
      { field: "ratio", from: "5:4", to: "4:3" }, { field: "tier", from: "4K", to: "2K" }],
  });
});

test("seedream-5-5 -> a model with qualities: the size and format carry over and no quality is invented", () => {
  const seedream = effectiveImageControls("fal", "seedream-5-5");
  assert.ok(seedream);
  // A node that ran on Seedream carries no quality; the change must not add one.
  const withQuality = spec({ ...seedream, qualities: ["low", "medium", "high"] });
  const result = migrateOptionValues(seedream, withQuality, { format: "png", size: "fal:16:9:2K" });
  assert.deepEqual(result, { values: { format: "png", size: "fal:16:9:2K" }, changes: [] });
});

test("a ratio the new fal model does not offer moves to the nearest one it does", () => {
  const seedream = effectiveImageControls("fal", "seedream-5-5");
  const narrow = spec({ ...seedream!, ratios: ["1:1", "4:3"] });
  // 21:9 = 2.333: |log(2.333/1)| = 0.847 against 1:1, |log(2.333/1.333)| = 0.560 against 4:3.
  assert.deepEqual(migrateOptionValues(seedream, narrow, { size: "fal:21:9:2K" }), {
    values: { size: "fal:4:3:2K" },
    changes: [{ field: "ratio", from: "21:9", to: "4:3" }],
  });
});

test("an unknown model gives no spec, and the migration then leaves the values alone", () => {
  assert.equal(effectiveImageControls("fal", "no-such-model"), null);
  const seedream = effectiveImageControls("fal", "seedream-5-5");
  const values: MigratableValues = { quality: "high", size: "fal:5:4:4K" };
  assert.deepEqual(migrateOptionValues(seedream, null, values), { values: { quality: "high", size: "fal:5:4:4K" }, changes: [] });
});
