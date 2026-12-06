import assert from "node:assert/strict";
import test from "node:test";
import { MpwService, type PromptEnhancer } from "../lib/mpw/service.ts";
import { mpwReferenceTask } from "../lib/mpw/references.ts";
import { mpwDefaultOn, mpwProviderExpansionOff, mpwSelfExpansion, parseMpwTargetIds, parseMpwVariation } from "../lib/mpw/target.ts";
import { mpwTargetFor, parseMpwRequestOptions } from "../lib/mpw/targetResolve.ts";

type Seen = Parameters<PromptEnhancer["enhance"]>[0];
function writer(finalPrompt: string) {
  const seen: Seen[] = [];
  const adapter: PromptEnhancer = { async enhance(input) { seen.push(input); return { finalPrompt }; } };
  return { seen, service: new MpwService({ codex: adapter }) };
}
const SEL = { engine: "codex", model: "fixture-writer" } as const;

test("the writer is told the target model, its cap and whether the model expands prompts itself", async () => {
  const { seen, service } = writer("A refined harbour at dusk");
  const target = mpwTargetFor("fal", "seedream-5-0-pro");
  assert.ok(target);
  await service.prepare("a quiet harbour", true, SEL, undefined, undefined, { target });
  const direction = seen[0]!.direction!;
  assert.equal(direction.target!.model, "seedream-5-0-pro");
  assert.equal(direction.target!.selfExpansion, "always");
  assert.ok(direction.target!.maxChars <= 4000);
  assert.match(direction.goal, /Strengthen how the request is expressed/, "the writer's aim is the expression, not an identity lock");
  assert.doesNotMatch(direction.keep, /exception/, "without a spread nothing may be staged differently");
  assert.equal(seen[0]!.input, "a quiet harbour");
});

test("a model that expands prompts itself does not switch an explicit writer off", async () => {
  const { seen, service } = writer("A refined harbour at dusk");
  const target = mpwTargetFor("fal", "seedream-5-0-pro");
  const text = await service.prepare("a quiet harbour", true, SEL, undefined, undefined, { target });
  assert.equal(text, "A refined harbour at dusk");
  assert.equal(seen.length, 1);
});

test("without a target or variation the writer gets the request exactly as before", async () => {
  const { seen, service } = writer("A refined harbour at dusk");
  await service.prepare("a quiet harbour", true, SEL);
  assert.equal(seen[0]!.direction, undefined);
  assert.equal(mpwReferenceTask("a quiet harbour", []), "a quiet harbour");
});

test("a final prompt longer than the target accepts is refused instead of cut", async () => {
  const { service } = writer("x".repeat(300));
  const target = { provider: "fixture", model: "short-model", promptMaxChars: 200, selfExpansion: "none" as const };
  await assert.rejects(service.prepare("a quiet harbour", true, SEL, undefined, undefined, { target }));
  const ok = writer("x".repeat(150));
  assert.equal((await ok.service.prepare("a quiet harbour", true, SEL, undefined, undefined, { target })).length, 150);
});

test("variation reaches the writer as a staging setting that leaves the fixed parts alone", async () => {
  const { seen, service } = writer("A refined harbour at dusk");
  await service.prepare("a quiet harbour", true, SEL, undefined, undefined, { variation: { index: 2, count: 4, spread: "moderate" } });
  const variation = seen[0]!.direction!.variation!;
  assert.deepEqual([variation.index, variation.count, variation.spread], [2, 4, "moderate"]);
  assert.match(variation.rule, /identity, outfit, logo/i);
  assert.match(seen[0]!.direction!.keep, /Do not add a scene, pose, prop or lighting/);
  assert.match(seen[0]!.direction!.keep, /only exception is the staging the variation rule below allows/, "the spread is the one allowed difference");
});

test("the wire form takes ids and a bounded variation only", () => {
  assert.deepEqual(parseMpwTargetIds({ provider: "fal", model: "seedream-5-0-pro" }), { provider: "fal", model: "seedream-5-0-pro" });
  assert.throws(() => parseMpwTargetIds({ provider: "fal", model: "x", promptMaxChars: 99999 }));
  assert.throws(() => parseMpwVariation({ index: 3, count: 2, spread: "wide" }));
  assert.throws(() => parseMpwVariation({ index: 1, count: 2, spread: "chaos" }));
  assert.equal(parseMpwVariation(undefined), undefined);
  assert.equal(parseMpwRequestOptions({ target: { provider: "fal", model: "seedream-5-0-pro" } }).target!.model, "seedream-5-0-pro");
  assert.throws(() => parseMpwRequestOptions({ variation: { index: 0, count: 2, spread: "wide" } }), { code: "MPW_INVALID_TARGET" });
});

test("Seedream cannot switch its expansion off and Wan can; the default starts writer-off for both", () => {
  assert.equal(mpwSelfExpansion("seedream-5-0-pro"), "always");
  assert.equal(mpwSelfExpansion("wan-3.0"), "optional");
  assert.equal(mpwSelfExpansion("gpt-image-2.5"), "none");
  assert.deepEqual(mpwProviderExpansionOff({ selfExpansion: "always", model: "seedream-5-0-pro" }), {});
  assert.deepEqual(mpwProviderExpansionOff({ selfExpansion: "optional", model: "wan-3.0" }), { enable_prompt_expansion: false });
  assert.deepEqual([mpwDefaultOn("seedream-5-0-pro"), mpwDefaultOn("wan-3.0"), mpwDefaultOn("gpt-image-2.5")], [false, false, true]);
});
