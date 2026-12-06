import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolve } from "node:path";
import {
  compileElements,
  ELEMENT_CAPACITY_DEFAULTS,
  ElementNotesTooLongError,
  ElementRefsEmptyError,
  UnknownElementIdError,
  type ElementDefinition,
} from "../lib/elementCompiler.ts";
import { config } from "../config.ts";
import { OAUTH_MAX_EDIT_IMAGES } from "../lib/oauthImages.ts";
import { REGISTRY } from "../lib/providers/registry.ts";

function element(id: string, overrides: Partial<ElementDefinition> = {}): ElementDefinition {
  return {
    id,
    name: id,
    kind: "character",
    refs: [`/${id}.png`],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function compile(elementIds: string[], elements: ElementDefinition[], overrides = {}) {
  return compileElements({
    elementIds,
    elements: new Map(elements.map((item) => [item.id, item])),
    existingRefs: [],
    provider: "gpt",
    mode: "image",
    capacity: ELEMENT_CAPACITY_DEFAULTS.gpt.image,
    ...overrides,
  });
}

describe("compileElements", () => {
  // An element keeps at most six references of its own (lib/elementCompiler.ts appendElementSlots); the GPT lane takes 16 in all.
  const paths = (id: string, count: number) => Array.from({ length: count }, (_, index) => `/${id}-${index}.png`);

  it("fills the GPT lane's sixteen reference slots from several elements", () => {
    const result = compile(["a", "b", "c"], [element("a", { refs: paths("a", 6) }), element("b", { refs: paths("b", 6) }), element("c", { refs: paths("c", 4) })]);
    assert.equal(result.referenceSlots.length, 16);
    assert.deepEqual(result.referenceSlots.map((slot) => slot.path), [...paths("a", 6), ...paths("b", 6), ...paths("c", 4)]);
    assert.deepEqual(result.droppedRefs, []);
  });

  it("keeps a seventeenth reference off the GPT lane: capacity is the lane limit, not a table of its own", () => {
    const result = compile(["a", "b", "c"], [element("a", { refs: paths("a", 6) }), element("b", { refs: paths("b", 6) }), element("c", { refs: paths("c", 5) })]);
    assert.equal(result.referenceSlots.length, 16);
    assert.deepEqual(result.droppedRefs, [{ path: "/c-4.png", reason: "reference_capacity_exceeded", elementId: "c" }]);
  });

  it("an edit leaves the source one of the GPT lane's slots: fifteen element references fit, a sixteenth does not", () => {
    const edit = { mode: "edit" as const, capacity: ELEMENT_CAPACITY_DEFAULTS.gpt.edit };
    const fits = compile(["a", "b", "c"], [element("a", { refs: paths("a", 6) }), element("b", { refs: paths("b", 6) }), element("c", { refs: paths("c", 3) })], edit);
    assert.equal(fits.referenceSlots.length, 15);
    assert.deepEqual(fits.droppedRefs, []);
    const over = compile(["a", "b", "c"], [element("a", { refs: paths("a", 6) }), element("b", { refs: paths("b", 6) }), element("c", { refs: paths("c", 4) })], edit);
    assert.equal(over.referenceSlots.length, 15);
    assert.deepEqual(over.droppedRefs, [{ path: "/c-3.png", reason: "reference_capacity_exceeded", elementId: "c" }]);
  });

  it("reads image and edit capacity from the registry limits and the GPT lane's edit-image cap", () => {
    const limit = (lane: string, mode: "image" | "edit") => (REGISTRY.find((entry) => entry.id === lane)!.referenceLimits as Record<string, number>)[mode]!;
    const total = (lane: "gpt" | "gemini" | "grok", mode: "image" | "edit") => ELEMENT_CAPACITY_DEFAULTS[lane][mode];
    const expected = (imageLimit: number, editLimit: number) => ({
      image: { maxTotalRefs: imageLimit, maxRefsPerElement: imageLimit },
      edit: { maxTotalRefs: editLimit - 1, maxRefsPerElement: editLimit - 1 },
    });
    assert.deepEqual({ image: total("grok", "image"), edit: total("grok", "edit") }, expected(limit("grok", "image"), limit("grok", "edit")));
    assert.deepEqual({ image: total("gemini", "image"), edit: total("gemini", "edit") }, expected(limit("gemini-api", "image"), limit("gemini-api", "edit")));
    assert.deepEqual({ image: total("gpt", "image"), edit: total("gpt", "edit") }, expected(OAUTH_MAX_EDIT_IMAGES, OAUTH_MAX_EDIT_IMAGES));
    assert.deepEqual({ image: total("gpt", "image"), edit: total("gpt", "edit") }, { image: { maxTotalRefs: 16, maxRefsPerElement: 16 }, edit: { maxTotalRefs: 15, maxRefsPerElement: 15 } });
    assert.deepEqual({ image: total("grok", "image"), edit: total("grok", "edit") }, { image: { maxTotalRefs: 5, maxRefsPerElement: 5 }, edit: { maxTotalRefs: 4, maxRefsPerElement: 4 } }, "Grok keeps its own 5");
    assert.equal(config.limits.maxRefCount >= OAUTH_MAX_EDIT_IMAGES, true, "the app cap does not lower the GPT lane here");
  });

  it("orders slots by selected element order", () => {
    const result = compile(["second", "first"], [element("first"), element("second")]);
    assert.deepEqual(result.referenceSlots.map((slot) => slot.elementId), ["second", "first"]);
  });

  it("limits refs to Grok per-element capacity", () => {
    const result = compile(["hero"], [element("hero", { refs: Array.from({ length: 6 }, (_, index) => `/hero-${index}.png`) })], {
      provider: "grok", capacity: ELEMENT_CAPACITY_DEFAULTS.grok.image,
    });
    assert.equal(result.referenceSlots.length, 5);
    assert.deepEqual(result.droppedRefs, []);
  });

  it("preserves continuity references in video mode", () => {
    const result = compile(["hero"], [element("hero", { refs: ["/hero-1.png", "/hero-2.png"] })], {
      existingRefs: [{ source: "continuity", path: "/previous.png" }],
      provider: "gemini", mode: "video", capacity: ELEMENT_CAPACITY_DEFAULTS.gemini.video,
    });
    // retainedExistingRefs are canonicalized via path.resolve — platform-aware (260719).
    assert.deepEqual(result.retainedExistingRefs, [{ source: "continuity", path: resolve("/previous.png") }]);
    assert.equal(result.referenceSlots.length, 2);
  });

  it("rejects notes-only elements without usable reference slots", () => {
    assert.throws(
      () => compile(["mood"], [element("mood", { refs: [], notes: "Use a quiet, noir mood." })]),
      ElementRefsEmptyError,
    );
  });

  it("deduplicates selected element IDs", () => {
    const result = compile(["hero", "hero"], [element("hero")]);
    assert.deepEqual(result.elementIds, ["hero"]);
    assert.equal(result.referenceSlots.length, 1);
  });

  it("deduplicates duplicate reference paths", () => {
    const result = compile(["hero"], [element("hero", { refs: ["/same.png", " /same.png "] })]);
    assert.equal(result.referenceSlots.length, 1);
    assert.deepEqual(result.droppedRefs, [{ path: " /same.png ", reason: "duplicate_higher_priority_source", elementId: "hero" }]);
  });

  it("throws for unknown element IDs under the error policy", () => {
    assert.throws(() => compile(["missing"], []), UnknownElementIdError);
  });

  it("collects unknown element IDs under the collect policy", () => {
    const result = compile(["missing", "hero"], [element("hero")], { missingPolicy: "collect" });
    assert.deepEqual(result.missingElementIds, ["missing"]);
    assert.deepEqual(result.elementIds, ["missing", "hero"]);
  });

  it("throws when a referenced element has no usable refs", () => {
    assert.throws(() => compile(["hero"], [element("hero", { refs: ["", " "] })]), ElementRefsEmptyError);
  });

  it("gives direct composer refs priority over duplicate element refs", () => {
    const result = compile(["hero"], [element("hero", { refs: ["/same.png"] })], {
      existingRefs: [{ source: "composer", path: "/same.png" }],
    });
    assert.deepEqual(result.retainedExistingRefs, [{ source: "composer", path: resolve("/same.png") }]);
    assert.deepEqual(result.referenceSlots, []);
    assert.deepEqual(result.droppedRefs, [{ path: "/same.png", reason: "duplicate_higher_priority_source", elementId: "hero" }]);
  });

  it("omits whitespace-only notes", () => {
    const result = compile(["hero"], [element("hero", { notes: "  \n " })]);
    assert.equal(result.notesFragment, "");
  });

  it("rejects notes longer than 800 characters", () => {
    assert.throws(() => compile(["hero"], [element("hero", { notes: "x".repeat(801) })]), ElementNotesTooLongError);
  });

  it("preserves selection order in the compiled element IDs", () => {
    const result = compile(["style", "product", "hero"], [element("hero"), element("product"), element("style")]);
    assert.deepEqual(result.elementIds, ["style", "product", "hero"]);
  });
});
