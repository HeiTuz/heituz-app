import type { ModelCapability } from "../../../shared/capability/schema";
import { maxImageInputs } from "../../../shared/capability/select";
import { DEFAULT_INPUT_COUNT } from "../../../shared/workflow/imageInputSlots";
import { capabilityForSelection } from "./modelCapabilitySelectors";
import { DEFAULT_NODE_REFERENCE_LIMIT } from "./referenceLimits";

/**
 * How many image input slots (`img1` ... `imgN`) a generate node can have, read from the model's own capability the way the
 * node's reference limit is (a model the list does not know keeps the old fixed five, a lower server cap holds everything).
 * GPT is 16, Grok 5, fal the model's own number. Changing a node's model changes N with it.
 */

/** The slice of app state this reads; structural so tests can pass a plain object. */
export interface InputSlotState {
  readonly modelCapabilities?: readonly ModelCapability[] | null | undefined;
  readonly provider: string;
  readonly imageModel?: string | null | undefined;
  readonly imageToolModel?: string | null | undefined;
  /** The server's configured cap; a model's capability can only tighten it. */
  readonly referenceLimit: number;
}

/** What of a node decides its model: its own lane and model, else the panel's. */
export interface InputSlotNode {
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly video?: unknown;
  readonly videoContinuity?: unknown;
}

/** `modelOverride` is the model a pick is about to set (`""` follows the panel), so a change can be checked before it is made. */
export function nodeMaxImageInputs(state: InputSlotState, node: InputSlotNode, modelOverride?: { provider?: string | null; model?: string | null }): number {
  const lane = (modelOverride?.provider !== undefined ? modelOverride.provider : node.provider) || state.provider;
  const model = (modelOverride?.model !== undefined ? modelOverride.model : node.model) || state.imageModel;
  const capability = state.modelCapabilities
    ? capabilityForSelection(state.modelCapabilities, { provider: lane, model, imageToolModel: lane === "api" ? state.imageToolModel : null }, state.provider)
    : undefined;
  const limit = capability ? maxImageInputs(capability) : DEFAULT_NODE_REFERENCE_LIMIT;
  return Math.max(DEFAULT_INPUT_COUNT, Math.min(limit, state.referenceLimit));
}
