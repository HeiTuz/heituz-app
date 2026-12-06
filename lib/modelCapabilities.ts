import { buildModelCapabilities, type LaneFacts, type ProviderManifestLike } from "../shared/capability/build.js";
import type { ModelCapabilityList } from "../shared/capability/schema.js";
import { laneControlTable } from "./modelControls.js";
import { OAUTH_MAX_EDIT_IMAGES, OAUTH_RENDER_MODEL } from "./oauthImages.js";
import { isLiveProbe, probeLimit } from "./liveProbe.js";
import { API_IMAGE_TOOL_MODELS } from "./oauthNormalize.js";
import { LANE_BILLING } from "./laneBilling.js";
import { REGISTRY, type CoreProviderId } from "./providers/registry.js";

/**
 * What the lane registry does not say about a lane, one entry per lane. A lane added to
 * REGISTRY without an entry here makes `buildModelCapabilities` throw, so the decision
 * cannot be skipped.
 *
 * billing: the subscription lanes are the user's own
 * account (ChatGPT/Codex and Grok, both called directly with the account the user connected;
 * plan decision 1, revised 2026-10-13, and no CLI is run for an image), the credit-billed lanes
 * are KIE (the development reference) and fal (the first paid provider, decision 3), and every
 * other lane (API-key lanes, local CLI, ComfyUI) is a development path that the product build
 * leaves out (plan section 5, "제품 빌드에서 빼는 것").
 *
 * supportsReconcile is true only where the code can look a submission up again after an
 * unknown outcome: KIE's task id (lib/kie/execution.ts) and fal's request id
 * (lib/fal/lookup.ts), both GET-only.
 * supportsCancel is true only where the provider is told to stop: ComfyUI's /interrupt
 * (lib/comfyImageAdapter.ts cancelComfyJob). Elsewhere cancel aborts the local wait.
 */
const LANE_FACTS: Record<CoreProviderId, LaneFacts> = {
  oauth: {
    // Plan decision 1 (revised 2026-10-13): the product calls the Codex backend directly with the
    // ChatGPT account the user connected (lib/codexBackend), the same way the Grok lane calls api.x.ai. No CLI is in this path.
    billing: LANE_BILLING.oauth, supportsReconcile: false, supportsCancel: false,
    // The GPT-6 model plans; the shared OAuth renderer renders (lib/oauthImages.ts).
    renderers: [OAUTH_RENDER_MODEL],
    // Historical gpt-image-2 only: a past live run measured
    // 1024x1024 requested, 1254x1254 returned. The current renderer is unmeasured; do not attach that old evidence.
    outputSize: "unverified",
  },
  // null first: the default when no image tool model is chosen.
  api: { billing: LANE_BILLING.api, supportsReconcile: false, supportsCancel: false, renderers: [null, ...API_IMAGE_TOOL_MODELS] },
  grok: { billing: LANE_BILLING.grok, supportsReconcile: false, supportsCancel: false },
  "grok-api": { billing: LANE_BILLING["grok-api"], supportsReconcile: false, supportsCancel: false },
  agy: { billing: LANE_BILLING.agy, supportsReconcile: false, supportsCancel: false },
  "gemini-api": { billing: LANE_BILLING["gemini-api"], supportsReconcile: false, supportsCancel: false },
  atlascloud: { billing: LANE_BILLING.atlascloud, supportsReconcile: false, supportsCancel: false },
  minimax: { billing: LANE_BILLING.minimax, supportsReconcile: false, supportsCancel: false },
  nai: { billing: LANE_BILLING.nai, supportsReconcile: false, supportsCancel: false },
  comfy: { billing: LANE_BILLING.comfy, supportsReconcile: false, supportsCancel: true },
  kie: { billing: LANE_BILLING.kie, supportsReconcile: true, supportsCancel: false },
  // fal: credit-billed, and a request can be looked up again with its request id (free GETs, a 30-day record, files for as long
  // as the lifecycle header says). supportsCancel stays false: "stops work that already started" is not something fal promises -
  // a queued request is removed, a running one may still finish (the adapter's best-effort PUT cancel does not change what the
  // ledger must assume). The size is ratio-only on both models until a measured run says more.
  fal: { billing: LANE_BILLING.fal, supportsReconcile: true, supportsCancel: false },
};

/**
 * The app's reference admission limit. OAuth keeps `OAUTH_MAX_EDIT_IMAGES` (16, measured on gpt-image-2
 * 2026-10-15, live matrix A40; not remeasured on 2.6). A lane that declares one (Grok 5, Gemini 3, fal 14: what
 * its endpoints accept) is held to the app's own cap too: the smaller of the lane's figure and `maxRefCount` wins, so raising
 * `maxRefCount` must never promise more than the provider takes, nor lowering it be ignored.
 * A development probe build (lib/liveProbe.ts) may lift the GPT figure past 16 to find where the endpoint refuses.
 */
function withRefCap(provider: ProviderManifestLike, cap: number): ProviderManifestLike {
  if (isLiveProbe() && provider.id === "grok") return { ...provider, referenceLimits: { image: cap, edit: cap } };
  if (provider.id === "oauth") {
    const limit = Math.min(cap, probeLimit("IMGGEN2_OAUTH_MAX_EDIT_IMAGES", isLiveProbe() ? cap : OAUTH_MAX_EDIT_IMAGES));
    return { ...provider, referenceLimits: { image: limit, edit: limit } };
  }
  if (provider.id !== "fal") return provider;
  const { image, edit } = provider.referenceLimits;
  return { ...provider, referenceLimits: { image: Math.min(image ?? cap, cap), edit: Math.min(edit ?? image ?? cap, cap) } };
}

/**
 * How many reference images a request to `provider` may carry next to the edit source (when it has one), or undefined when the
 * lane declares no limit. This is the capability list's `maxReferences` (shared/capability/select.ts) read from the registry,
 * so admission, the element compiler and the UI share one number: `referenceLimits.edit` counts every image the upstream gets.
 */
export function laneMaxReferences(provider: string, hasSource: boolean, maxRefCount: number): number | undefined {
  const lane = REGISTRY.find((entry) => entry.id === provider);
  if (!lane) return undefined;
  const { image, edit } = withRefCap(lane, maxRefCount).referenceLimits;
  const limit = hasSource ? edit : image;
  return limit === undefined ? undefined : Math.max(0, limit - Number(hasSource));
}

/** A model that declares its own reference limit (the fal models added in bundle D) is held to it, capped like the lane; every other model reads its lane's. */
export function modelMaxReferences(input: { provider: string; model?: string | undefined; hasSource: boolean; maxRefCount: number }): number | undefined {
  const row = REGISTRY.find((entry) => entry.id === input.provider)?.models.find((entry) => entry.kind === "image" && entry.id === input.model);
  if (!(row as { controls?: { referenceLimits?: unknown } } | undefined)?.controls?.referenceLimits) {
    return laneMaxReferences(input.provider, input.hasSource, input.maxRefCount);
  }
  const capability = buildServerModelCapabilities(input.maxRefCount).capabilities.find(entry => entry.lane === input.provider && entry.model === input.model);
  if (!capability) return laneMaxReferences(input.provider, input.hasSource, input.maxRefCount);
  return Math.max(0, (input.hasSource ? capability.referenceLimits.edit : capability.referenceLimits.image) - Number(input.hasSource));
}

/** @param maxRefCount `config.limits.maxRefCount`, the cap for lanes that declare none. */
export function buildServerModelCapabilities(
  maxRefCount: number,
  options: { oauthMaskField?: "guide" | "native"; grokPlanner?: boolean } = {},
): ModelCapabilityList {
  return buildModelCapabilities({
    providers: REGISTRY.map((provider) => withRefCap(provider, maxRefCount)),
    laneFacts: LANE_FACTS,
    laneControls: laneControlTable(options.oauthMaskField, { grokPlanner: options.grokPlanner === true }),
    defaultReferenceLimit: maxRefCount,
  });
}
