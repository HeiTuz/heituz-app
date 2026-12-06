import {
  maxReferences,
  referenceLimit,
  canPromiseOutputSize,
  selectLaneCapabilities,
  selectModelCapability,
  selectRenderers,
  type CapabilityKey,
} from "../../../shared/capability/select";
import type { ModelCapability } from "../../../shared/capability/schema";

/**
 * The one way the create form and the node inspector read model capabilities, so a limit
 * or a size guarantee cannot differ between the two screens.
 */
export {
  maxReferences, referenceLimit, canPromiseOutputSize, selectLaneCapabilities, selectModelCapability, selectRenderers,
};
export type { CapabilityKey };

export interface CapabilitySelection {
  /** Lane id. Empty or missing falls back to `defaultLane`. */
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  /** The API lane's image tool model, i.e. its renderer. */
  readonly imageToolModel?: string | null | undefined;
}

/**
 * Capability behind a lane / model / renderer choice. The create form passes its form
 * state, the node inspector passes an image node's `data` (`data.provider` overrides the
 * workspace lane, so pass the workspace lane as `defaultLane`).
 */
export function capabilityForSelection(
  capabilities: readonly ModelCapability[],
  selection: CapabilitySelection,
  defaultLane: string,
): ModelCapability | undefined {
  if (!selection.model) return undefined;
  return selectModelCapability(capabilities, {
    lane: selection.provider || defaultLane,
    model: selection.model,
    ...(selection.imageToolModel ? { renderer: selection.imageToolModel } : {}),
  });
}
