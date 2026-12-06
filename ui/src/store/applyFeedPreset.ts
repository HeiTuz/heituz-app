import type { PresetFeedItemView } from "../../../shared/preset/feedTypes";
import { t } from "../i18n";
import type { FormKey } from "../lib/basicImageForm";
import { askConfirm } from "../lib/confirmQueue";
import { DEFAULT_IMAGE_MODEL, IMAGE_MODEL_OPTIONS } from "../lib/imageModels";
import { navigateTo } from "../lib/navigate";
import { sizeForAspect } from "../lib/presetFeedModel";
import { applyFormBindings } from "./applyFormBindings";
import { requestPromptFocus } from "./promptFocus";
import { useAppStore } from "./useAppStore";

/**
 * "Create with this style": the preset's prompt, its ratio and the GPT model go into the create form and the form opens with the
 * cursor in the prompt. The model is always the ChatGPT account lane's default, whatever model made the original: the presets are
 * written for GPT, and the details dialog names the original model as information only. An account that is not connected changes
 * nothing here: the form's own connect hint speaks. Nothing is sent: no run, no MPW call, no credit. A prompt the user is writing
 * is replaced only after they say yes, and the reference images and every other setting stay as they are. The preset is not
 * remembered anywhere after this (not in the form, not in the run's bindings): what it contributed is the prompt text, which the
 * result records like any prompt.
 */

/** The lane and model "create with this style" selects: the ChatGPT account lane at its default image model. */
const APPLY_PROVIDER = "oauth";

/** Whether the form holds a prompt this would replace. */
export function wouldReplacePrompt(preset: Pick<PresetFeedItemView, "prompt">): boolean {
  const current = useAppStore.getState().prompt;
  return current.trim() !== "" && current !== preset.prompt;
}

async function confirmReplace(preset: PresetFeedItemView, size: string | null): Promise<boolean> {
  if (!wouldReplacePrompt(preset)) return true;
  const model = IMAGE_MODEL_OPTIONS.find((option) => option.value === DEFAULT_IMAGE_MODEL)?.shortLabel ?? DEFAULT_IMAGE_MODEL;
  const settings = [
    ...(preset.aspect && size ? [{ label: t("presets.detail.aspect"), value: `${preset.aspect} · ${size}` }] : []),
    { label: t("presets.apply.model"), value: model },
  ];
  return askConfirm({ variant: "notice", kind: "applyPreset", count: 0, prompt: preset.prompt.slice(0, 600), settings });
}

/** Returns whether the form was filled (false when the user kept their own prompt). */
export async function applyFeedPreset(preset: PresetFeedItemView): Promise<boolean> {
  const size = sizeForAspect(preset.aspect);
  if (!await confirmReplace(preset, size)) return false;
  const keys = new Set<FormKey>(size ? ["prompt", "provider", "model", "size"] : ["prompt", "provider", "model"]);
  const skipped = applyFormBindings({ prompt: preset.prompt, provider: APPLY_PROVIDER, model: DEFAULT_IMAGE_MODEL, ...(size ? { size } : {}) }, keys);
  navigateTo("classic");
  requestPromptFocus();
  // A ratio the form could not take is not claimed: the toast then names only the prompt.
  const sizeApplied = size !== null && !skipped.includes("size");
  const message = sizeApplied ? t("presets.applied", { title: preset.title }) : t("presets.appliedPrompt", { title: preset.title });
  useAppStore.getState().showToast(message, false);
  return true;
}
