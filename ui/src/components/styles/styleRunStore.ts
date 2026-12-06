import { create } from "zustand";
import { useAppStore } from "../../store/useAppStore";
import type { AppState } from "../../store/storeTypes";
import { isCanceledGenerationError } from "../../store/storeHelpers";
import { postGenerateStream } from "../../lib/api-generation";
import { imageOptionSupport, imageRequestOptions } from "../../lib/imageOptionSupport";
import { coreImageRequestModel } from "../../lib/coreSelection";
import { handleError } from "../../lib/errorHandler";
import { captureLaneRequest } from "../../lib/laneCooldownUi";
import { isCanceledInDoubt } from "../../lib/canceledInDoubt";
import { isCoreProviderId, PROVIDER_SURFACE_SUPPORT } from "../../generated/providers";
import { photoAsReference, type MyPhoto } from "../../lib/myPhotos";
import { photosToSend } from "../../lib/photoReferences";
import { closestStyleRatio, promptForPhotos, STYLE_ASPECT_RATIOS, styleSizeForRatio, type PhotoStyle, type StyleAspectRatio } from "../../lib/photoStyles";
import { effectiveReferenceLimit } from "../../lib/referenceLimits";
import { activeCapabilityOf } from "../../lib/capabilityFacts";
import { isCreditLane } from "../../lib/modelRowChips";
import type { GenerateItem, GenerateRequest } from "../../types";
import { isMultiResponse } from "../../types";
import { styleInputPrefix } from "../../lib/styleCandidates";
import { runStyleWorkflow, usesStyleWorkflow } from "./styleWorkflow";
import { STYLING_MAX_REFERENCES } from "../../../../shared/workflow/styling";

/** Why a run ended without a picture; the screen turns each into one localized line. */
export type StyleRunFailure = "failed" | "noReferenceLane" | "canceledInDoubt" | "creditModel";

export type StyleRunState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly photoId: string; readonly styleId: string }
  | { readonly kind: "done"; readonly photoId: string; readonly styleId: string; readonly image: string; readonly filename: string | null; readonly requestId: string }
  | { readonly kind: "failed"; readonly reason: StyleRunFailure };

/**
 * The run lives outside the screen, like the create screen's flights: leaving the tab does not cancel a request the account may
 * already be paying for, and coming back shows how it ended. Only the cancel button stops it.
 */
export const useStyleRun = create<{ state: StyleRunState; items: readonly GenerateItem[] }>(() => ({ state: { kind: "idle" }, items: [] }));
let controller: AbortController | null = null;
let workflowRunning = false;
const setRun = (state: StyleRunState) => useStyleRun.setState({ state });

function laneTakesReferences(provider: string): boolean {
  return !isCoreProviderId(provider) || PROVIDER_SURFACE_SUPPORT[provider].generate.references;
}

/**
 * How many photos of the person a run may send: the selected image model's reference limit, the same one the create screen counts
 * with (a styles run is always an image, so a video model picked elsewhere does not count).
 */
export function styleReferenceLimit(s: AppState = useAppStore.getState()): number {
  const capability = activeCapabilityOf({ ...s, videoModelSelected: false });
  if (usesStyleWorkflow(s)) {
    const limit = STYLING_MAX_REFERENCES;
    return Math.min(s.referenceLimit, limit, capability?.referenceLimits.image ?? limit);
  }
  return effectiveReferenceLimit({ provider: s.provider, serverLimit: s.referenceLimit, videoModelSelected: false,
    capability });
}

const RATIO_TIER_SIZE = /^(?:grok|fal|kie|kie-sunburst):/;

/**
 * The ratios a styles run can send as picked on the selected lane and model. The subscription image lane takes every listed
 * pixel size. A lane with its own ratio list (Grok, fal, KIE, MiniMax) offers only the ratios its model lists: xAI has no 4:5,
 * and the server would send "auto" in its place. A ratio-and-tier size the model's table refuses (KIE has no 4:5 at 2K) is left
 * out too, since the request would go without a size.
 */
export function styleRatioChoices(s: AppState = useAppStore.getState()): readonly StyleAspectRatio[] {
  if (s.provider === "oauth") return STYLE_ASPECT_RATIOS;
  const model = coreImageRequestModel(s);
  const listed = imageOptionSupport(s.provider, model ?? "").spec?.ratios ?? null;
  const resolved = s.getResolvedSize();
  const offered = STYLE_ASPECT_RATIOS.filter((ratio) => {
    if (listed && !listed.includes(ratio)) return false;
    const size = styleSizeForRatio(ratio, resolved);
    return !RATIO_TIER_SIZE.test(size) || imageRequestOptions(s.provider, model, { size }).size === size;
  });
  // A lane that would take none (its size is not readable here) keeps the whole list rather than an empty pick.
  return offered.length > 0 ? offered : STYLE_ASPECT_RATIOS;
}

/** The request a styles run sends: the lane and model the user already chose elsewhere, one image, MPW bypassed. */
export function buildRequest(style: PhotoStyle, references: string[], picked: StyleAspectRatio, s: AppState): GenerateRequest {
  const ratio = closestStyleRatio(picked, styleRatioChoices(s));
  // A pixel size suits the subscription image lane; any other lane keeps its resolution while taking the picked ratio.
  const size = styleSizeForRatio(ratio, s.provider === "oauth" ? style.size : s.getResolvedSize());
  return {
    prompt: promptForPhotos(style, references.length),
    n: 1,
    mode: "direct",
    references,
    requestId: `sty_${crypto.randomUUID()}`,
    ...imageRequestOptions(s.provider, coreImageRequestModel(s), { quality: s.quality, size, format: s.format, moderation: s.moderation }),
  };
}

/** The first image as the history row the create screen would record for it. */
function itemOf(res: Awaited<ReturnType<typeof postGenerateStream>>, prompt: string): GenerateItem {
  if (isMultiResponse(res)) {
    const first = res.images[0];
    if (!first?.image) throw new Error("No image returned");
    return { ...first, prompt, provider: res.provider, quality: res.quality, size: res.size, model: res.model ?? null, createdAt: first.createdAt ?? Date.now() };
  }
  if (!res.image) throw new Error("No image returned");
  return {
    image: res.image, filename: res.filename, prompt, elapsed: res.elapsed, provider: res.provider, usage: res.usage,
    requestId: res.requestId ?? null, quality: res.quality, size: res.size, actualPrompt: res.actualPrompt,
    model: res.model ?? null, createdAt: Date.now(),
  };
}

function settleFailure(error: unknown, own: AbortController, lane: ReturnType<typeof captureLaneRequest>): void {
  if (isCanceledInDoubt(error)) { setRun({ kind: "failed", reason: "canceledInDoubt" }); return; }
  if (own.signal.aborted || isCanceledGenerationError(error) || (error instanceof Error && error.name === "AbortError")) return;
  // Login, account limits and the like get the app's own card or toast; the screen keeps one plain line.
  handleError(error, useAppStore.getState(), lane);
  setRun({ kind: "failed", reason: "failed" });
}

export async function runStyle(photo: MyPhoto, style: PhotoStyle, options: { readonly companions: readonly MyPhoto[]; readonly ratio: StyleAspectRatio }): Promise<void> {
  if (workflowRunning || useStyleRun.getState().state.kind === "running") return;
  const current = useAppStore.getState();
  const resolvedSize = current.getResolvedSize();
  const s: AppState = { ...current, getResolvedSize: () => resolvedSize };
  const provider = s.provider;
  const workflow = usesStyleWorkflow(s);
  const limit = styleReferenceLimit(s);
  if (isCreditLane(provider, s.modelCapabilities) && !workflow) { setRun({ kind: "failed", reason: "creditModel" }); return; }
  if ((!workflow && !laneTakesReferences(provider)) || limit === 0) { setRun({ kind: "failed", reason: "noReferenceLane" }); return; }
  controller?.abort();
  const own = new AbortController();
  controller = own;
  workflowRunning = workflow;
  const lane = captureLaneRequest(provider);
  setRun({ kind: "running", photoId: photo.id, styleId: style.id });
  try {
    const sent = photosToSend(photo, options.companions, limit);
    const references = await Promise.all(sent.map((one) => photoAsReference(one, own.signal)));
    const base = buildRequest(style, references, options.ratio, s);
    const request = { ...base, requestId: `${await styleInputPrefix(sent.map((one) => one.id), style.id, base.prompt)}${crypto.randomUUID()}` };
    const item = workflow
      ? await runStyleWorkflow(request, own.signal)
      : { ...itemOf(await postGenerateStream(request, { signal: own.signal }), request.prompt), requestId: request.requestId };
    if (controller !== own) return;
    if (!item) return;
    useStyleRun.setState((current) => ({
      state: { kind: "done", photoId: photo.id, styleId: style.id, image: item.image, filename: item.filename ?? null, requestId: request.requestId },
      items: [item, ...current.items],
    }));
    if (item.filename) void useAppStore.getState().addGeneratedHistoryItem(item, { select: false });
  } catch (error) {
    if (controller === own) settleFailure(error, own, lane);
  } finally {
    if (controller === own) {
      controller = null;
      workflowRunning = false;
      if (useStyleRun.getState().state.kind === "running") setRun({ kind: "idle" });
    }
  }
}

/** The cancel button: stops the request; a request the server had already taken comes back as "canceledInDoubt". */
export function cancelStyleRun(): void {
  controller?.abort();
  if (!workflowRunning) setRun({ kind: "idle" });
}

export function clearStyleRunFailure(): void {
  if (useStyleRun.getState().state.kind === "failed") setRun({ kind: "idle" });
}
