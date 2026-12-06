import { incomingPromptEdge } from "../lib/workflowPrompt";
import type { ClientNodeId } from "../lib/graph";
import { effectiveCoreGenerationMode } from "../lib/coreGenerationMode";
import { t } from "../i18n";
import { composePrompt, formatSize } from "./storePersistence";
import { getCustomSizeConfirmation } from "./storeHelpers";
import { abortFlight } from "./flightAbortRegistry";
import { mpwStopsEntry } from "./mpwEntryGuard";
import { useMpwStore } from "./mpwStore";
import { templateOnlyBlockOf } from "../lib/basicImageForm";
import { productCreditRow } from "../lib/creditRow";
import { costLineOf, costLineStopsRun, costLineText } from "../lib/costLine";
import { getLaneCatalogSnapshot } from "../lib/laneCatalog";
import { creditsRunnable } from "../lib/modelRowChips";
import { readCreditRunState } from "../hooks/useCreditPlan";
import { surfaceStateOfRun } from "../lib/creditPlanModel";
import { IS_DEV_UI } from "../lib/devMode";
import { createRouteOf, formSourceOf, runCreateImpl } from "./storeFormRun";
import { requestWorkSettings, workDefaultsSeen } from "./workSettingsRequest";
import type { AppState, StoreSet, StoreGet } from "./storeTypes";
import { confirmAccountCount } from "../lib/accountCountConsent";

/**
 * What a credit model in a product build says instead of running, or null when it can be asked: the credit state is anything but
 * `unavailable` and the lane is ready. A signed-out, unregistered, loading or failed credit state is not a stop for an image run: it goes
 * on to the plan dialog, which blocks a credit step that cannot be paid for and offers the way out (I1: nothing is sent without that
 * dialog). A video run has no plan dialog, so it stops on those states too (`strict`), saying which one it is.
 */
async function creditEntryStop(provider: string, strict: boolean): Promise<string | null> {
  // Only fal runs on credits in a product build: any other credit row (KIE from a saved selection) stops without asking anyone.
  if (provider !== "fal") return costLineText(t, { kind: "creditsNotReady", reason: "pending" });
  const creditState = surfaceStateOfRun(await readCreditRunState());
  const laneReady = getLaneCatalogSnapshot().catalog?.[provider]?.status === "ready";
  const runnable = creditsRunnable({ devUi: false, laneReady, creditState });
  const view = costLineOf({ billing: "credits", count: null, maximum: false, mpw: false, creditsRunnable: runnable, creditState });
  return costLineStopsRun(view) || (strict && view.kind === "creditsState") ? costLineText(t, view) : null;
}

/** A first create (the work defaults not seen yet) whose run has no plan dialog to show them in. */
export function firstCreateNeedsDefaults(state: AppState, mode: ReturnType<typeof effectiveCoreGenerationMode>): boolean {
  if (workDefaultsSeen()) return false;
  return mode !== "image" || createRouteOf(state).kind === "classic";
}

export async function generateImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const s = get();
  const prompt = composePrompt(s.prompt, s.insertedPrompts);
  if (!prompt) return;
  if (missingElementsBlock(get)) return;
  // A lane only the template run can use, with something switched on that the template does not carry: stopped here, before
  // the multimode and classic branches, because none of them has a request that lane accepts.
  if (templateOnlyBlockOf(formSourceOf(s)).length > 0) {
    get().showToast(t("form.templateOnly.toast"), true);
    return;
  }
  // A credit model in a product build (the fal lane, or the KIE lane when a saved selection still points at it) that cannot be asked at
  // all (no cloud, or its lane is not ready): the button says so, and so does every other way in (the prompt's shortcut, the home and
  // create composers). Any other credit state goes on to the plan dialog.
  const mode = effectiveCoreGenerationMode(s);
  if (productCreditRow(s, Boolean(IS_DEV_UI))) {
    const stop = await creditEntryStop(s.provider, mode === "video");
    if (stop) { get().showToast(stop, true); return; }
  }
  // #13: the first create is confirmed where the work defaults are shown. A template run shows them in its plan dialog; a run that has no
  // plan dialog (multimode, a video, a classic request) shows them here, once, and goes on when they are saved or skipped.
  if (firstCreateNeedsDefaults(s, mode)) {
    requestWorkSettings({ first: true, then: () => { void get().generate(); } });
    return;
  }
  if (mode === "video") return get().runVideoGenerate();
  if (useMpwStore.getState().enabled && await mpwStopsEntry(get)) return;
  // NovelAI never takes the multimode path: the persisted preference is left
  // untouched so other lanes keep it, but a hidden toggle must not steer this
  // one (devlog 004 B4).
  const useMultimode = mode === "multimode";
  const pending = getCustomSizeConfirmation(s, { kind: useMultimode ? "multimode" : "classic" });
  if (pending) {
    set({ customSizeConfirm: pending });
    return;
  }
  if (!await confirmAccountCount(get)) return;
  if (useMultimode) {
    await get().generateMultimode();
    return;
  }
  await runCreateImpl(undefined, set, get);
}

export function cancelMultimodeImpl(set: StoreSet, get: StoreGet): void {
  const flightId = get().multimodePreviewFlightId;
  if (!flightId) return;
  abortFlight(flightId);
  void get().cancelInFlightJob(flightId);
  set((state) => {
    const current = state.multimodeSequences[flightId];
    if (!current) return {};
    return {
      multimodeSequences: {
        ...state.multimodeSequences,
        [flightId]: { ...current, status: "canceled" },
      },
    };
  });
}

/** Missing element selections block every generation entry (WP 110
 * EM-09). Returns true when blocked (and toasts). Checked at generateImpl,
 * custom-size approval, and animate — the check must also run AFTER any
 * modal, since catalog state can change while it is open. */
export function missingElementsBlock(get: StoreGet): boolean {
  if ((get().missingElementIds ?? []).length > 0) {
    get().showToast(t("toast.missingElements"), true);
    return true;
  }
  return false;
}

export async function confirmCustomSizeAdjustmentImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const pending = get().customSizeConfirm;
  if (!pending) return;
  // Recheck missing only for classic/multimode continuations — node
  // continuations (node, node-in-place, node-variation) never send global
  // elementIds and are out of scope (110, Euler round 3).
  if ((pending.continuation.kind === "classic" || pending.continuation.kind === "multimode") && (missingElementsBlock(get) || !await confirmAccountCount(get))) return;
  const adjustedSize = formatSize(pending.adjustedW, pending.adjustedH);
  set({
    customW: pending.adjustedW,
    customH: pending.adjustedH,
    customSizeConfirm: null,
  });
  if (pending.continuation.kind === "classic") {
    if (useMpwStore.getState().enabled && await mpwStopsEntry(get)) return;
    await runCreateImpl(adjustedSize, set, get);
    return;
  }
  if (pending.continuation.kind === "multimode") {
    if (useMpwStore.getState().enabled && await mpwStopsEntry(get)) return;
    await get().generateMultimode(adjustedSize);
    return;
  }
  if (pending.continuation.kind === "node-in-place") {
    await get().runGenerateNodeInPlace(pending.continuation.clientId, {
      sizeOverride: adjustedSize,
    });
    return;
  }
  if (pending.continuation.kind === "node-variation") {
    await get().generateNodeVariation(pending.continuation.clientId, adjustedSize);
    return;
  }
  await get().runGenerateNode(pending.continuation.clientId, adjustedSize);
}

export async function generateNodeImpl(
  clientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const node = get().graphNodes.find((n) => n.id === clientId);
  if (!node) return;
  const { prompt } = node.data;
  if (!prompt.trim() && (get().videoModelSelected || !incomingPromptEdge(get().graphEdges, clientId))) {
    get().showToast(t("toast.promptRequired"), true);
    return;
  }
  if (get().videoModelSelected) {
    if (incomingPromptEdge(get().graphEdges, clientId)) { get().showToast(t("workflow.edgeImageOnly"), true); return; }
    return get().runVideoGenerate(clientId);
  }
  const pending = getCustomSizeConfirmation(get(), { kind: "node", clientId });
  if (pending) {
    set({ customSizeConfirm: pending });
    return;
  }
  await get().runGenerateNode(clientId);
}

export async function generateNodeInPlaceImpl(
  clientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const node = get().graphNodes.find((n) => n.id === clientId);
  if (!node) return;
  if (!node.data.prompt.trim() && (get().videoModelSelected || !incomingPromptEdge(get().graphEdges, clientId))) {
    get().showToast(t("toast.promptRequired"), true);
    return;
  }
  if (get().videoModelSelected) {
    if (incomingPromptEdge(get().graphEdges, clientId)) { get().showToast(t("workflow.edgeImageOnly"), true); return; }
    return get().runVideoGenerate(clientId);
  }
  const pending = getCustomSizeConfirmation(get(), { kind: "node-in-place", clientId });
  if (pending) {
    set({ customSizeConfirm: pending });
    return;
  }
  await get().runGenerateNodeInPlace(clientId);
}

export async function generateNodeVariationImpl(
  clientId: ClientNodeId,
  sizeOverride: string | undefined,
  set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const source = get().graphNodes.find((n) => n.id === clientId);
  if (!source) return;
  if (!source.data.prompt.trim() && (get().videoModelSelected || !incomingPromptEdge(get().graphEdges, clientId))) {
    get().showToast(t("toast.promptRequired"), true);
    return;
  }
  if (get().videoModelSelected) {
    const targetClientId = get().addSiblingNode(clientId);
    return get().runVideoGenerate(targetClientId);
  }
  if (!sizeOverride) {
    const pending = getCustomSizeConfirmation(get(), { kind: "node-variation", clientId });
    if (pending) {
      set({ customSizeConfirm: pending });
      return;
    }
  }
  const targetClientId = get().addSiblingNode(clientId);
  const text = incomingPromptEdge(get().graphEdges, clientId);
  if (text) get().connectNodes(text.source, targetClientId, text.sourceHandle, "prompt-in");
  await get().runGenerateNodeInPlace(targetClientId, { sizeOverride });
}

export async function runGenerateNodeImpl(
  clientId: ClientNodeId,
  sizeOverride: string | undefined,
  _set: StoreSet,
  get: StoreGet,
): Promise<void> {
  const requestedNode = get().graphNodes.find((n) => n.id === clientId);
  const targetClientId = requestedNode?.data.status === "ready" && (requestedNode.data.n ?? 1) === 1
    ? get().addSiblingNode(clientId)
    : clientId;
  const text = incomingPromptEdge(get().graphEdges, clientId);
  if (text && targetClientId !== clientId) get().connectNodes(text.source, targetClientId, text.sourceHandle, "prompt-in");
  await get().runGenerateNodeInPlace(targetClientId, { sizeOverride });
}
