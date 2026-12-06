import assert from "node:assert/strict";
import { test } from "node:test";
import { localDateOf, localMomentOf } from "../ui/src/lib/creditPlan.ts";
import { sampleImagesOf } from "../ui/src/lib/creditPlanModel.ts";

/**
 * Two small pure helpers of the credit surfaces (plan v2 P4 BC): the one local date the plan block and the plan dialog share, and how many images a plan's
 * grant makes on a sample model.
 */

test("one local calendar day and moment for every billing line, the same in the settings' plan block and the plan dialog", () => {
  const evening = new Date(2026, 10, 14, 23, 45).getTime();
  assert.equal(localDateOf(evening), "2026-11-14", "the person's own day, not the UTC one");
  assert.equal(localMomentOf(evening), "2026-11-14 23:45");
  const early = new Date(2026, 0, 5, 0, 5).getTime();
  assert.equal(localDateOf(early), "2026-01-05");
  assert.equal(localMomentOf(early), "2026-01-05 00:05");
});

test("how many images a plan's grant makes on a sample model: the cheapest firm price, else the cheapest start (then 'up to'), rounded down, never zero images claimed", () => {
  assert.deepEqual(sampleImagesOf(100, [{ amount: 6, basis: "firm" }, { amount: 4, basis: "firm" }]), { n: 25, basis: "firm" });
  assert.deepEqual(sampleImagesOf(100, [{ amount: 3, basis: "provisional" }, { amount: 6, basis: "firm" }]), { n: 16, basis: "firm" }, "a firm price before a start, even a dearer one");
  assert.deepEqual(sampleImagesOf(100, [{ amount: 9, basis: "provisional" }, { amount: 7.2, basis: "provisional" }]), { n: 12, basis: "provisional" }, "rounded up in price, down in images");
  assert.equal(sampleImagesOf(100, []), null);
  assert.equal(sampleImagesOf(100, [{ amount: 0, basis: "firm" }]), null, "a price of zero is no price");
  assert.equal(sampleImagesOf(0, [{ amount: 6, basis: "firm" }]), null);
  assert.equal(sampleImagesOf(5, [{ amount: 6, basis: "firm" }]), null, "less than one image is not 'about 0 images'");
});
