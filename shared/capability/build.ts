import type {
  BillingKind, ImageOptionName, ModelCapability, ModelCapabilityList, OutputSizeKind, SizeContract,
} from "./schema.js";
import { MODEL_CAPABILITIES_SCHEMA_ID } from "./schema.js";
import type { LaneControlSpec, LaneControls, ModelControlOverride } from "./controls.js";
import { controlOverrideIssues, resolveModelControls } from "./controls.js";

/**
 * Structural view of a lane manifest (lib/providers/registry.ts `REGISTRY`). Declared here,
 * not imported, so shared/ never reaches into server code; the server binds the real
 * registry in lib/modelCapabilities.ts and the compiler checks the fit.
 */
export interface ProviderManifestLike {
  readonly id: string;
  readonly imageOptions?: { readonly fields: readonly ImageOptionName[]; readonly size: SizeContract };
  readonly catalogAccess?: "static" | "runtime";
  readonly referenceLimits: { readonly image?: number; readonly edit?: number; readonly video?: number };
  readonly models: ReadonlyArray<{
    readonly id: string;
    readonly kind: "image" | "video";
    readonly supports: { readonly generate: boolean; readonly edit: boolean; readonly mask: boolean; readonly streaming: boolean };
    readonly controls?: ModelControlOverride;
  }>;
}

/** What the registry does not know about a lane. Every lane must have an entry. */
export interface LaneFacts {
  readonly billing: BillingKind;
  readonly supportsReconcile: boolean;
  readonly supportsCancel: boolean;
  /** Renderers to list per model; null is "the model renders, or the lane picks". Default `[null]`. */
  readonly renderers?: ReadonlyArray<string | null>;
  /** Override for the value derived from the lane's size contract. */
  readonly outputSize?: OutputSizeKind;
  readonly outputSizeEvidence?: string;
}

export interface BuildCapabilitiesInput {
  readonly providers: readonly ProviderManifestLike[];
  readonly laneFacts: Readonly<Record<string, LaneFacts>>;
  /** Per-lane control specs; every lane must have an entry. */
  readonly laneControls: Readonly<Record<string, LaneControls>>;
  /** Reference cap for lanes whose manifest declares none (`limits.maxRefCount`). */
  readonly defaultReferenceLimit: number;
}

/**
 * `ratio-mapped` lanes send a ratio and nothing else, so a pixel size cannot be pinned;
 * every other contract says nothing measurable. `exact` therefore only comes from facts.
 */
function derivedOutputSize(contract: SizeContract | undefined): OutputSizeKind {
  return contract === "ratio-mapped" ? "ratio-only" : "unverified";
}

function referenceLimits(
  provider: ProviderManifestLike,
  model: ProviderManifestLike["models"][number],
  fallback: number,
): ModelCapability["referenceLimits"] {
  const runtime = provider.catalogAccess === "runtime";
  if (model.kind === "video") return { image: 0, edit: 0, video: provider.referenceLimits.video ?? 0 };
  // A lane that cannot edit takes no reference images (same rule as deriveProviderSurfaceSupportFrom).
  const takesReferences = runtime || model.supports.edit;
  if (!takesReferences) return { image: 0, edit: 0, video: 0 };
  // A model-declared limit replaces the lane's, still capped by the app's own cap.
  const declared = model.controls?.referenceLimits;
  const image = declared?.image !== undefined
    ? Math.min(declared.image, fallback)
    : provider.referenceLimits.image ?? fallback;
  // Each mode the model leaves out keeps the lane's value.
  const edit = model.supports.edit
    ? (declared?.edit !== undefined
      ? Math.min(declared.edit, fallback)
      : provider.referenceLimits.edit ?? provider.referenceLimits.image ?? fallback)
    : 0;
  return { image, edit, video: 0 };
}

/**
 * The effective control spec. Image models resolve the lane's spec against the model's
 * restatement; video models take no image options, so they get the lane's prompt cap and
 * reference limits with everything else neutral (video controls arrive in a later bundle).
 */
function modelControls(
  model: ProviderManifestLike["models"][number],
  lane: LaneControls,
  renderer: string | null,
  limits: ModelCapability["referenceLimits"],
): ModelCapability["controls"] {
  const base: LaneControlSpec = lane.base;
  if (model.kind !== "image") {
    return {
      ratios: null,
      tiers: null,
      qualities: null,
      seed: false,
      formats: null,
      mask: "none",
      referenceLimits: { ...limits },
      promptMaxChars: base.promptMaxChars,
      advanced: [],
    };
  }
  return resolveModelControls(lane, model.controls, renderer, limits);
}

export function buildModelCapabilities(input: BuildCapabilitiesInput): ModelCapabilityList {
  const capabilities: ModelCapability[] = [];
  const runtimeLanes: string[] = [];
  for (const provider of input.providers) {
    const facts = input.laneFacts[provider.id];
    if (!facts) throw new Error(`MODEL_CAPABILITY_FACTS_MISSING:${provider.id}`);
    const laneControls = input.laneControls[provider.id];
    if (!laneControls) throw new Error(`MODEL_CAPABILITY_CONTROLS_MISSING:${provider.id}`);
    if (provider.catalogAccess === "runtime") runtimeLanes.push(provider.id);
    const options = {
      fields: [...(provider.imageOptions?.fields ?? [])],
      sizeContract: provider.imageOptions?.size ?? "unverified-output",
    };
    for (const model of provider.models) {
      if (model.controls) {
        const issues = controlOverrideIssues(model.controls);
        if (issues.length > 0) {
          throw new Error(`MODEL_CONTROLS_INVALID:${provider.id}/${model.id}:${issues.join("; ")}`);
        }
      }
      for (const renderer of facts.renderers ?? [null]) {
        const limits = referenceLimits(provider, model, input.defaultReferenceLimit);
        const controls = modelControls(model, laneControls, renderer, limits);
        // A mask mode and the mask flag must tell the same story.
        if ((controls.mask === "none") === model.supports.mask) {
          throw new Error(`MODEL_CONTROLS_INVALID:${provider.id}/${model.id}:mask ${controls.mask} with supports.mask ${String(model.supports.mask)}`);
        }
        capabilities.push({
          lane: provider.id,
          model: model.id,
          renderer,
          kind: model.kind,
          billing: facts.billing,
          supportsReconcile: facts.supportsReconcile,
          supportsCancel: facts.supportsCancel,
          operations: { ...model.supports },
          referenceLimits: limits,
          outputSize: facts.outputSize ?? derivedOutputSize(options.sizeContract),
          ...(facts.outputSizeEvidence ? { outputSizeEvidence: facts.outputSizeEvidence } : {}),
          options: { ...options, fields: [...options.fields] },
          controls,
        });
      }
    }
  }
  return { schema: MODEL_CAPABILITIES_SCHEMA_ID, capabilities, runtimeLanes };
}
