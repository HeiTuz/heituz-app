// Provider-aware composer reference-image limits. Mirrors the server's hard
// caps so users hit the boundary at attach time, not as a 400 at generate:
// - lib/generatePipeline.ts: grok/grok-api/agy/gemini-api image editing <= 3
// - routes/video.ts: grok ref2v <= MAX_REF2V_REFERENCES (7)
// - lib/minimaxImageAdapter.ts: MiniMax takes a single subject_reference
// - gpt oauth/api: server capabilities.limits.maxRefCount (referenceLimit)
// - the selected model's capability (GET /api/capabilities/models) can only tighten the lane figure: the Codex OAuth lane
//   never passes the 16 the Images endpoints take (measured 2026-10-15), however high the configured cap is.
import type { Provider } from "../types";
import { isCoreProviderId, PROVIDER_REFERENCE_LIMITS, PROVIDER_SURFACE_SUPPORT } from "../generated/providers";
import type { ModelCapability } from "../../../shared/capability/schema";
import { capabilityForSelection, maxReferences } from "./modelCapabilitySelectors";

export const GROK_FAMILY_IMAGE_REF_LIMIT = PROVIDER_REFERENCE_LIMITS.grok.image;
export const MINIMAX_IMAGE_REF_LIMIT = PROVIDER_REFERENCE_LIMITS.minimax.image;
export const GROK_VIDEO_REF_LIMIT = PROVIDER_REFERENCE_LIMITS.grok.video;

type LaneLimits = { readonly image?: number; readonly edit?: number; readonly video?: number };

// Every lane cap comes from the manifest by lookup, not by matching Grok's
// number. Value-matching silently dropped Atlas (10), so the tray allowed more
// references than lib/generatePipeline.ts accepts whenever serverLimit > 10.
function laneLimit(provider: Provider, mode: "image" | "video"): number | undefined {
  const limits = (PROVIDER_REFERENCE_LIMITS as Record<string, LaneLimits | undefined>)[provider];
  return limits?.[mode];
}

export function effectiveReferenceLimit(input: {
  provider: Provider;
  serverLimit: number;
  videoModelSelected: boolean;
  /** The selected model's capability, when the server's list has loaded and knows the model. */
  capability?: ModelCapability | undefined;
}): number {
  if (input.videoModelSelected) return Math.min(input.serverLimit, GROK_VIDEO_REF_LIMIT);
  // An absent numeric cap is not the same as an unsupported reference input.
  if (isCoreProviderId(input.provider) && !PROVIDER_SURFACE_SUPPORT[input.provider].generate.references) return 0;
  const lane = laneLimit(input.provider, "image");
  const limit = lane === undefined ? input.serverLimit : Math.min(input.serverLimit, lane);
  return input.capability ? Math.min(limit, input.capability.referenceLimits.image) : limit;
}

/** What a node takes when the server's capability list has nothing to say about its model. */
export const DEFAULT_NODE_REFERENCE_LIMIT = 5;

/** The slice of app state a node's reference limit reads. Structural so tests can pass a plain object. */
export interface NodeReferenceLimitState {
  readonly modelCapabilities?: readonly ModelCapability[] | null | undefined;
  readonly provider: string;
  readonly imageModel?: string | null | undefined;
  readonly imageToolModel?: string | null | undefined;
  /** The server's configured cap; a model's capability can only tighten it. */
  readonly referenceLimit: number;
}

/**
 * How many references one node may carry: its own model's capability (a node with an edit source gives one slot of the edit
 * limit to that source), never above the configured cap. A model the list does not know keeps the old fixed five.
 */
export function nodeReferenceLimit(state: NodeReferenceLimitState, node: { provider?: string | null | undefined; model?: string | null | undefined; parentServerNodeId?: string | null | undefined }): number {
  const lane = node.provider || state.provider;
  const capability = state.modelCapabilities
    ? capabilityForSelection(state.modelCapabilities, { provider: lane, model: node.model || state.imageModel, imageToolModel: lane === "api" ? state.imageToolModel : null }, state.provider)
    : undefined;
  return capability ? Math.min(maxReferences(capability, Boolean(node.parentServerNodeId)), state.referenceLimit) : DEFAULT_NODE_REFERENCE_LIMIT;
}
