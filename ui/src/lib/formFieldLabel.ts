import type { FormBindings, FormKey } from "./basicImageForm";
import { imageQualityLabel } from './imageQualityLabel';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** One literal key per field, so the dictionary contract can see every key the form's parameter labels use. */
export function formFieldLabel(t: Translate, key: FormKey): string {
  switch (key) {
    case "prompt": return t("form.field.prompt");
    case "mpwEnabled": return t("form.field.mpwEnabled");
    case "mpwEngine": return t("form.field.mpwEngine");
    case "mpwModel": return t("form.field.mpwModel");
    case "provider": return t("form.field.provider");
    case "model": return t("form.field.model");
    case "size": return t("form.field.size");
    case "quality": return t("form.field.quality");
    case "format": return t("form.field.format");
    case "moderation": return t("form.field.moderation");
    case "imageToolModel": return t("form.field.imageToolModel");
    case "reasoningEffort": return t("form.field.reasoningEffort");
    case "webSearchEnabled": return t("form.field.webSearchEnabled");
    case "promptMode": return t("form.field.promptMode");
    case "references": return t("form.field.references");
  }
}

const PROMPT_SHOWN = 80;

/** One literal key per choice, so the dictionary contract can see every key the form's choices use (the form's own words for them). */
function choiceText(t: Translate, key: FormKey, value: unknown): string | null {
  if (key === "quality") {
    switch (value) {
      case "low": return t("quality.lowLabel");
      case "medium": return t("quality.mediumLabel");
      case "high": return t("quality.highLabel");
      case "xhigh": return t("quality.xhighLabel");
      case "max": return t("quality.maxLabel");
    }
  } else if (key === "moderation") {
    return value === "auto" ? t("moderation.autoLabel") : value === "low" ? t("moderation.lowLabel") : null;
  } else if (key === "promptMode") {
    return value === "direct" ? t("form.value.promptDirect") : value === "auto" ? t("form.value.promptAuto") : null;
  } else if (key === "reasoningEffort") {
    return effortText(t, value);
  }
  return null;
}

/** The effort's name alone (the settings screen's longer line explains it, in a sentence whose separator differs by language). */
function effortText(t: Translate, value: unknown): string | null {
  switch (value) {
    case "none": return t("form.value.effort.none");
    case "low": return t("form.value.effort.low");
    case "medium": return t("form.value.effort.medium");
    case "high": return t("form.value.effort.high");
    case "xhigh": return t("form.value.effort.xhigh");
    case "max": return t("form.value.effort.max");
    default: return null;
  }
}

/** A value as the form words it: a choice by its label in the user's language, the rest as it is. */
export function valueText(t: Translate, key: FormKey, value: unknown): string {
  const choice = choiceText(t, key, value);
  if (choice !== null) return choice;
  if (typeof value === "boolean") return t(value ? "form.value.on" : "form.value.off");
  if (key === "references" && Array.isArray(value)) return t("form.value.images", { n: value.length });
  if (key === "prompt" && typeof value === "string") return value.length > PROMPT_SHOWN ? `${value.slice(0, PROMPT_SHOWN)}...` : value;
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

/** The values a form run sends, as rows the plan dialog can list ("settings to send"). Image bytes appear only as a count. */
export function bindingRows(t: Translate, bindings: FormBindings, keys: readonly FormKey[]): Array<{ label: string; value: string }> {
  return keys.filter((key) => key in bindings).map((key) => ({ label: formFieldLabel(t, key), value: key === 'quality' && typeof bindings.quality === 'string'
    ? imageQualityLabel(t, { provider: typeof bindings.provider === 'string' ? bindings.provider : undefined, quality: bindings.quality }) : valueText(t, key, bindings[key]) }));
}

/** The settings a "generate anew" lists before it sends anything, in the order of the form. */
const ANEW_ROW_KEYS: readonly FormKey[] = ["prompt", "provider", "model", "size", "quality", "format", "moderation", "imageToolModel", "reasoningEffort", "webSearchEnabled", "promptMode", "references"];

/**
 * The rows for a request's values. The request may be a template run's bindings or a classic request's body (same key names;
 * a classic body keeps its images as a list of base64 strings, which this only counts).
 */
export function settingsRowsOf(t: Translate, values: Readonly<Record<string, unknown>>): Array<{ label: string; value: string }> {
  return bindingRows(t, values as FormBindings, ANEW_ROW_KEYS);
}
