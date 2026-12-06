import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STYLING_OPTIONS, STYLING_SLOTS, composeStylingPrompt, isStylingNodeData, stylingOf, stylingPlacements, stylingProblems, stylingRefLabel, stylingSlotInputs, stylingSlotLocked,
  stylingSlotsOf, type StylingPlacement,
} from "../shared/workflow/styling.ts";

const photos = (name: string, n = 1) => ({ referencePaths: Array.from({ length: n }, (_, i) => `${name}/${i}.png`) });
const base = { person: photos("p"), outer: photos("o", 3), bottom: photos("b") };
const sentence = (key: keyof typeof STYLING_OPTIONS, value: string) => STYLING_OPTIONS[key].find((c) => c.value === value)!.sentence;
/** The ordinal label the prompt uses for a slot's photos, from the module's own function (the wording is not repeated here). */
const labelOf = (slots: unknown, slot: (typeof STYLING_SLOTS)[number]): string => stylingRefLabel(stylingPlacements(slots).find((p) => p.slot === slot) as StylingPlacement);
const stateSentences = Object.entries(STYLING_OPTIONS).flatMap(([key, list]) => key.startsWith("scene") || key === "shoes.fallback" ? [] : list.map((c) => c.sentence));

test("default options add no state sentence", () => {
  const prompt = composeStylingPrompt({}, base);
  for (const text of stateSentences) assert.ok(!prompt.includes(text.replace("{name}", "").replace("{of}", "")));
  assert.equal(prompt, composeStylingPrompt(undefined, base));
});

test("empty slots drop out of the ordinals and the following ones close up", () => {
  const ranges = (slots: unknown) => stylingPlacements(slots).map((p) => [p.slot, p.first, p.count]);
  assert.deepEqual(ranges(base), [["person", 1, 1], ["outer", 2, 3], ["bottom", 5, 1]]);
  assert.deepEqual(ranges({ person: photos("p"), bottom: photos("b") }), [["person", 1, 1], ["bottom", 2, 1]]);
  // The prompt names each filled non-model slot's own range, once, in the fixed slot order.
  const prompt = composeStylingPrompt({}, base);
  const at = [labelOf(base, "outer"), labelOf(base, "bottom")].map((label) => prompt.indexOf(label));
  assert.ok(at.every((index) => index >= 0) && at[0]! < at[1]!);
  assert.notEqual(labelOf(base, "outer"), labelOf(base, "bottom"));
});

test("two model photos push the ordinals and widen the model reference", () => {
  const slots = { ...base, person: photos("p", 2) };
  assert.deepEqual(stylingPlacements(slots).map((p) => [p.slot, p.first, p.count]), [["person", 1, 2], ["outer", 3, 3], ["bottom", 6, 1]]);
  const prompt = composeStylingPrompt({}, slots);
  // The model's range label is in the prompt, and the other slots' labels moved with the ordinals.
  const one = composeStylingPrompt({}, base);
  assert.notEqual(labelOf(slots, "person"), labelOf(base, "person"));
  assert.ok(prompt.includes(labelOf(slots, "person")) && !one.includes(labelOf(slots, "person")));
  assert.ok(prompt.includes(labelOf(slots, "outer")) && !prompt.includes(labelOf(base, "outer")));
});

test("the shoes sentence follows the shoes photo", () => {
  const without = composeStylingPrompt({}, base);
  const withShoes = composeStylingPrompt({}, { ...base, shoes: photos("s") });
  assert.ok(without.includes(sentence("shoes.fallback", "")));
  assert.ok(!withShoes.includes(sentence("shoes.fallback", "")));
  assert.ok(withShoes.includes(labelOf({ ...base, shoes: photos("s") }, "shoes")));
  assert.ok(composeStylingPrompt({ shoes: { fallback: "loafers" } }, base).includes(sentence("shoes.fallback", "loafers")));
  assert.ok(!composeStylingPrompt({ scene: { pose: "upper" } }, base).includes(sentence("shoes.fallback", "")));
});

test("the fallback bottom is written only when both bottom and dress are empty", () => {
  const styling = { bottom: { fallback: "jeans" } };
  const fallback = sentence("bottom.fallback", "jeans");
  assert.ok(composeStylingPrompt(styling, { person: photos("p"), top: photos("t") }).includes(fallback));
  assert.ok(!composeStylingPrompt(styling, base).includes(fallback));
  assert.ok(!composeStylingPrompt(styling, { person: photos("p"), dress: photos("d") }).includes(fallback));
});

test("a dress photo is listed as the dress and its fit sentence names the dress", () => {
  const prompt = composeStylingPrompt({ dress: { fit: "over" } }, { person: photos("p"), dress: photos("d") });
  assert.ok(prompt.includes(labelOf({ person: photos("p"), dress: photos("d") }, "dress")));
  assert.ok(prompt.includes(sentence("dress.fit", "over").replace("{name}", "원피스")));
});

test("with two upper-body slots the owner prefixes the sleeve sentence, with one it does not", () => {
  const styling = { outer: { sleeve: "rolled" } };
  const bare = sentence("outer.sleeve", "rolled").replace("{of}", "");
  const one = composeStylingPrompt(styling, base);
  const two = composeStylingPrompt(styling, { ...base, top: photos("t") });
  assert.ok(one.includes(bare));
  const prefixed = sentence("outer.sleeve", "rolled").replace("{of}", "아우터의 ");
  assert.ok(two.includes(prefixed));
  assert.ok(!two.replace(prefixed, "").includes(bare));
});

test("scene, backdrop photo, free text and the refined sentence", () => {
  const withBackdrop = composeStylingPrompt({ freePrompt: "원문", freePromptRefined: "다듬은 문장" }, { ...base, backdrop: photos("k") });
  assert.ok(withBackdrop.includes(labelOf({ ...base, backdrop: photos("k") }, "backdrop")));
  assert.ok(!composeStylingPrompt({}, base).includes(labelOf({ ...base, backdrop: photos("k") }, "backdrop")));
  assert.ok(withBackdrop.includes("다듬은 문장") && !withBackdrop.includes("원문"));
  assert.ok(composeStylingPrompt({ freePrompt: "원문" }, base).includes("원문"));
});

test("the boundary cleaners drop unknown values and bad paths", () => {
  assert.equal(stylingOf({ outer: { fit: "nonsense", closure: 3 } }).outer.fit, "");
  assert.equal(stylingOf({ outer: { fit: "over" } }).outer.fit, "over");
  const slots = stylingSlotsOf({ person: photos("p"), outer: { referencePaths: ["../x.png"] }, top: { referencePaths: [] }, junk: photos("j") });
  assert.deepEqual(Object.keys(slots), ["person"]);
});

test("problem codes", () => {
  assert.deepEqual(stylingProblems(base), []);
  assert.deepEqual(stylingProblems({ outer: photos("o") }), ["STYLING_MODEL_REQUIRED"]);
  assert.deepEqual(stylingProblems({ person: photos("p"), shoes: photos("s") }), ["STYLING_GARMENT_REQUIRED"]);
  assert.deepEqual(stylingProblems({ person: photos("p"), dress: photos("d"), top: photos("t") }), ["STYLING_SLOT_CONFLICT"]);
  assert.deepEqual(stylingProblems({ person: photos("p"), outer: photos("d"), dress: photos("d") }), ["STYLING_DUPLICATE_REFERENCE"]);
  assert.deepEqual(stylingProblems({ person: photos("p"), outer: photos("o", 6), bottom: photos("b", 5) }), ["STYLING_TOO_MANY_REFERENCES"]);
  assert.deepEqual(stylingProblems({ person: photos("p"), outer: photos("o"), dress: photos("d") }), []);
});

test("a slot entry the cleaner would drop is refused first", () => {
  for (const bad of [{ junk: photos("j") }, { outer: { referencePaths: ["../x.png"] } }, { outer: { referencePaths: [] } }, [photos("p")]]) {
    assert.equal(stylingProblems(bad)[0], "STYLING_SLOT_INVALID");
  }
  assert.equal(stylingProblems({ ...base, junk: photos("j") })[0], "STYLING_SLOT_INVALID");
  assert.ok(!stylingProblems(undefined).includes("STYLING_SLOT_INVALID"));
  assert.ok(!stylingProblems({}).includes("STYLING_SLOT_INVALID"));
});

test("either styling or slots makes a styling node", () => {
  assert.equal(isStylingNodeData({ styling: {} }), true);
  assert.equal(isStylingNodeData({ slots: {} }), true);
  assert.equal(isStylingNodeData({ prompt: "x" }), false);
  assert.equal(isStylingNodeData({ characterSheet: {} }), false);
});

test("slot inputs follow the fixed slot order, not the key order", () => {
  const inputs = stylingSlotInputs("n1", { backdrop: photos("k"), person: photos("p"), outer: photos("o", 2), shoes: photos("s") });
  assert.deepEqual(inputs.map((input) => input.nodeId), ["n1#person", "n1#outer", "n1#shoes", "n1#backdrop"]);
  assert.deepEqual(inputs[1]?.referencePaths, ["o/0.png", "o/1.png"]);
  assert.deepEqual(inputs.map((input) => input.nodeId.split("#")[1]), STYLING_SLOTS.filter((slot) => inputs.some((input) => input.nodeId.endsWith(`#${slot}`))));
});

test("every table row says whether it was measured", () => {
  for (const list of Object.values(STYLING_OPTIONS)) for (const choice of list) assert.ok(choice.measure === "measured" || choice.measure === "trial");
});

test("a slot key that is an inherited object property counts as an unknown key", () => {
  for (const key of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
    const slots = JSON.parse(`{"${key}": {"referencePaths": ["x.png"]}, "person": {"referencePaths": ["p.png"]}}`);
    assert.equal(stylingProblems(slots)[0], "STYLING_SLOT_INVALID", key);
  }
});

test("the measured rows are the ones the measurements showed the model follows", () => {
  const measured = (key: keyof typeof STYLING_OPTIONS) => STYLING_OPTIONS[key].every((choice) => choice.measure === "measured");
  // Generic nouns ("아우터", "상의") for fastening and fit, and the three default bottoms, held in the measurements.
  for (const key of ["outer.closure", "outer.fit", "top.fit", "outer.sleeve", "top.sleeve", "outer.hood", "top.hood", "outer.zipper", "top.zipper", "bottom.fallback"] as const) assert.ok(measured(key), key);
  // Everything about the model's looks, the dress and the bag has not been measured.
  for (const key of ["person.height", "person.bodyType", "person.hairColor", "person.emotion", "dress.fit", "bag.carry", "bottom.hem"] as const) assert.ok(!measured(key), key);
});

test("a dress locks the top and the bottom slots, and nothing else", () => {
  const withDress = { dress: ["d.png"] };
  assert.deepEqual(STYLING_SLOTS.filter((slot) => stylingSlotLocked(withDress, slot)), ["top", "bottom"]);
  assert.deepEqual(STYLING_SLOTS.filter((slot) => stylingSlotLocked({ outer: ["o.png"] }, slot)), []);
});
