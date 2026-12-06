import type { Quality } from "../../types";
import { laneIsTemplateOnly } from "../../lib/basicImageForm";
import { generationSummary, type SummaryState } from "../../lib/generationSummary";
import { imageOptionSupport } from "../../lib/imageOptionSupport";

/**
 * The options a person changes often (size, quality, count) as the line of chips under the model of the create form, and the footer summary's
 * jumps to them. Which of the three the selected model has is decided here the way the generation controls panel decides what it draws
 * (`GenerationControlsPanel`): a lane with its own controls (video, ComfyUI, NovelAI, Gemini, agy) has none of them, KIE has no count, and a
 * lane that makes one image per request shows a count that cannot be changed. Pure: no React, no store, no request.
 */

export type OptionSlot = "size" | "quality" | "count";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type OptionSlotState = SummaryState;

export interface OptionSlots {
  readonly size: boolean;
  readonly quality: boolean;
  /** `fixed`: the count is shown and cannot be changed (a lane that makes one image per request). */
  readonly count: "free" | "fixed" | null;
}

export function optionSlotsOf(s: OptionSlotState): OptionSlots {
  const none: OptionSlots = { size: false, quality: false, count: null };
  const { provider } = s;
  // A video model, a ComfyUI workflow and the NovelAI, agy and Gemini controls are each their own panel: no chips for them.
  if (s.videoModelSelected || provider === "comfy" || provider === "nai" || provider === "agy" || provider === "gemini-api") return none;
  const support = imageOptionSupport(provider, s.imageModel, s.imageToolModel);
  const grok = provider === "grok" || provider === "grok-api";
  return {
    size: grok || support.has("size"),
    quality: !grok && support.has("quality") && support.qualities.length > 1,
    count: provider === "kie" ? null : laneIsTemplateOnly(provider) ? "fixed" : "free",
  };
}

/** One literal key per quality, so the dictionary contract can see every key this uses. */
export function qualityLabel(t: Translate, quality: Quality): string {
  switch (quality) {
    case "low": return t("quality.lowLabel");
    case "medium": return t("quality.mediumLabel");
    case "high": return t("quality.highLabel");
    case "xhigh": return t("quality.xhighLabel");
    default: return t("quality.maxLabel");
  }
}

export interface OptionChip {
  readonly slot: OptionSlot;
  /** The option's name ("Size"), and its value now ("1:1 · 1024x1024"). */
  readonly name: string;
  readonly value: string;
  readonly fixed: boolean;
}

/** The chips of the selected model, in the order the controls are in: size, quality, count. */
export function optionChipsOf(s: SummaryState & { readonly quality: Quality }, resolvedSize: string, t: Translate): OptionChip[] {
  const slots = optionSlotsOf(s);
  const view = generationSummary(s, resolvedSize);
  const chips: OptionChip[] = [];
  if (slots.size && view.size !== null) {
    chips.push({ slot: "size", name: t("size.title"), value: view.size === "auto" ? t("generationSummary.auto") : view.size, fixed: false });
  }
  if (slots.quality) chips.push({ slot: "quality", name: t("quality.title"), value: qualityLabel(t, s.quality), fixed: false });
  if (slots.count !== null && view.count !== null) {
    chips.push({ slot: "count", name: t("count.title"), value: t(view.maximum ? "generationSummary.maximum" : "generationSummary.images", { count: view.count }), fixed: slots.count === "fixed" });
  }
  return chips;
}
