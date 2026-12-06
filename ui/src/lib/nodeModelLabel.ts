import { isManagedProvider } from "./customerDisplay";
import { getImageModelOptionsForProvider, IMAGE_MODEL_OPTIONS, VIDEO_MODEL_OPTIONS } from "./imageModels";
import { isCoreProviderId } from "../generated/providers";

/**
 * Display name for a node's model, with the same resolution rules ManagedNodeModel
 * uses for its option labels: catalog entries resolve to the translated full label
 * (or the customer-facing label on managed providers); a model the catalog does not
 * know falls back to its raw string; no model at all means there is nothing to show.
 */
export function nodeModelLabel(
  t: (key: string) => string,
  provider: string | null | undefined,
  model: string | null | undefined,
  video = false,
): string | null {
  if (!model) return null;
  if (!isCoreProviderId(provider)) return model;
  // Hidden models (fal Nano Banana 2) keep their product name: hiding only keeps them off new pick lists.
  const catalog = video
    ? (["grok", "grok-api"].includes(provider) ? VIDEO_MODEL_OPTIONS : [])
    : isManagedProvider(provider) ? IMAGE_MODEL_OPTIONS.filter((entry) => entry.providerHint === provider) : getImageModelOptionsForProvider(provider);
  const option = catalog.find((entry) => (entry.value as string) === model);
  if (!option) return model;
  return isManagedProvider(provider) ? option.shortLabel : t(option.fullLabelKey);
}
