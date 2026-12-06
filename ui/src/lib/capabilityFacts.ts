import type { BillingKind, ModelCapability, OutputSizeKind } from "../../../shared/capability/schema";
import { capabilityForSelection, maxReferences } from "./modelCapabilitySelectors";

/**
 * What the form says about the model it is about to use: how many reference images it takes, whether the size it is asked for
 * is the size it returns, and who pays. Everything here comes from the server's capability list; a model the list does not
 * know gets no facts rather than invented ones.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** The slice of app state that picks one capability. Structural so tests can pass a plain object. */
export interface CapabilitySelectionState {
  readonly modelCapabilities?: readonly ModelCapability[] | null | undefined;
  readonly provider: string;
  readonly imageModel: string | null | undefined;
  readonly imageToolModel?: string | null | undefined;
  readonly videoModelSelected?: string | false | undefined;
}

/**
 * The capability behind the current form selection, or undefined when there is none to speak of: the list has not loaded,
 * the lane is a video or ComfyUI selection (their limits come from elsewhere), or the model is not in the list.
 * Only the API lane has a renderer to choose; a stale renderer left over from it must not hide another lane's capability.
 */
export function activeCapabilityOf(state: CapabilitySelectionState): ModelCapability | undefined {
  if (!state.modelCapabilities || state.videoModelSelected) return undefined;
  return capabilityForSelection(
    state.modelCapabilities,
    {
      provider: state.provider,
      model: state.imageModel,
      imageToolModel: state.provider === "api" ? state.imageToolModel : null,
    },
    state.provider,
  );
}

export interface CapabilityFacts {
  /** Reference images one request may carry with no edit source. */
  readonly maxRefs: number;
  /** Reference images an edit request may carry, counting the source image. */
  readonly editRefs: number;
  readonly size: OutputSizeKind;
  /** The measurement behind `size`, when someone took one: what was asked for and what came back. */
  readonly sizeEvidence: { readonly requested: string; readonly returned: string } | null;
  readonly billing: BillingKind;
  readonly canEdit: boolean;
  readonly canMask: boolean;
  readonly canReconcile: boolean;
  readonly canCancel: boolean;
  /** What renders the pixels when that is not the model itself. */
  readonly renderer: string | null;
}

/** The capability list states the measurement as text ("1024x1024 requested, 1254x1254 returned", after a source note); only that pair is shown. */
function sizeEvidenceOf(text: string | undefined): CapabilityFacts["sizeEvidence"] {
  const match = text ? /(\d+x\d+) requested, (\d+x\d+) returned/.exec(text) : null;
  return match ? { requested: match[1]!, returned: match[2]! } : null;
}

export function capabilityFactsOf(capability: ModelCapability): CapabilityFacts {
  return {
    maxRefs: maxReferences(capability, false),
    editRefs: capability.referenceLimits.edit,
    size: capability.outputSize,
    sizeEvidence: sizeEvidenceOf(capability.outputSizeEvidence),
    billing: capability.billing,
    canEdit: capability.operations.edit,
    canMask: capability.operations.mask,
    canReconcile: capability.supportsReconcile,
    canCancel: capability.supportsCancel,
    renderer: capability.renderer,
  };
}

/** One literal key per case, so the dictionary contract can see every key this uses. */
export function sizeFactLabel(t: Translate, size: OutputSizeKind): string {
  switch (size) {
    case "exact": return t("capability.exact");
    case "ratio-only": return t("capability.ratioOnly");
    default: return t("capability.unverified");
  }
}

export function billingFactLabel(t: Translate, billing: BillingKind): string {
  switch (billing) {
    case "subscription": return t("capability.billing.subscription");
    case "credits": return t("capability.billing.credits");
    default: return t("capability.billing.dev");
  }
}
