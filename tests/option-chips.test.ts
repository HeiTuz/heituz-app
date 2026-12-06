import assert from "node:assert/strict";
import { test } from "node:test";
import { optionChipsOf, optionSlotsOf, qualityLabel } from "../ui/src/components/form/optionChipModel.ts";
import type { SummaryState } from "../ui/src/lib/generationSummary.ts";

/**
 * The create form's option chips (plan v2 S3, B3a): which of size, quality and count the selected model has, decided the way the generation controls panel
 * decides what it draws. A lane with a panel of its own has none; KIE has no count; a lane that makes one image per request has its count locked.
 */

const form: SummaryState & { quality: "low" | "medium" | "high" } = {
  provider: "oauth", uiMode: "classic", imageModel: "gpt-6.1-sol", imageToolModel: null, quality: "medium", count: 2, multimode: false, multimodeMaxImages: 4,
  referenceImages: [], providerUrlReference: null, referenceLimit: null, videoModelSelected: false, videoResolution: "720p", videoAspectRatio: "16:9",
  comfyWorkflow: null, comfyVideoWorkflow: null,
};
const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? JSON.stringify(vars) : ""}`;

test("a GPT model on the user's account has all three, and the count is free", () => {
  assert.deepEqual(optionSlotsOf(form), { size: true, quality: true, count: "free" });
});

test("a lane with a panel of its own has no chips: video, ComfyUI, NovelAI, agy and the Gemini API", () => {
  for (const provider of ["comfy", "nai", "agy", "gemini-api"]) assert.deepEqual(optionSlotsOf({ ...form, provider } as never), { size: false, quality: false, count: null }, provider);
  assert.deepEqual(optionSlotsOf({ ...form, videoModelSelected: "grok-imagine-video" }), { size: false, quality: false, count: null });
});

test("KIE has no count, and the credit lane makes one image per request, so its count is shown and locked", () => {
  assert.equal(optionSlotsOf({ ...form, provider: "kie", imageModel: "gpt-image-2-text-to-image" } as never).count, null);
  assert.equal(optionSlotsOf({ ...form, provider: "fal", imageModel: "gpt-image-2-5-flare" } as never).count, "fixed");
});

test("the chips say the option and its value now, in the order of the controls, and a locked one says it is fixed", () => {
  const chips = optionChipsOf(form, "1024x1024", t);
  assert.deepEqual(chips.map((chip) => chip.slot), ["size", "quality", "count"]);
  assert.equal(chips[0]!.value, "1:1 · 1024×1024");
  assert.equal(chips[1]!.value, "quality.mediumLabel");
  assert.equal(chips[2]!.value, 'generationSummary.images{"count":2}');
  assert.ok(chips.every((chip) => !chip.fixed));
  const locked = optionChipsOf({ ...form, provider: "fal", imageModel: "gpt-image-2-5-flare" } as never, "1024x1024", t);
  assert.equal(locked.find((chip) => chip.slot === "count")?.fixed, true);
});

test("a quality has one key each, so the dictionary contract sees every key", () => {
  for (const quality of ["low", "medium", "high", "xhigh", "max"] as const) assert.match(qualityLabel(t, quality), /^quality\.\w+Label$/);
});
