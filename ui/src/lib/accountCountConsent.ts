import type { AppState, StoreGet } from "../store/storeTypes";
import { askConfirm } from "./confirmQueue";
import { t } from "../i18n";
import { useLaneCooldownState } from "./laneCooldownUi";
import { useMpwStore } from "../store/mpwStore";

export interface AccountCountModel {
  readonly variant: "account-count";
  readonly count: number;
  readonly planner: boolean;
  readonly batch: boolean;
  /** The first image goes alone before the rest (see firstRenderGoesAlone). */
  readonly firstAlone: boolean;
  readonly ticks: number | null;
  readonly prompt: string;
}

/**
 * Whether a classic job of several images sends its first render alone (lib/laneCooldown.ts createLaneGate): on the account lanes the
 * server gates, unless the images go as one request (batchN) or as multimode stages. The rest wait for how it ended (U4e, option a).
 */
export function firstRenderGoesAlone(state: Pick<AppState, "provider" | "multimode" | "imageLaneControls" | "count" | "videoModelSelected">): boolean {
  return (state.provider === "oauth" || state.provider === "grok" || state.provider === "grok-api") && !state.videoModelSelected
    && !state.multimode && state.imageLaneControls?.batchN !== true && state.count > 1;
}

export function accountCountModel(state: AppState): AccountCountModel | null {
  if ((state.provider !== "oauth" && state.provider !== "grok") || state.videoModelSelected) return null;
  const count = state.multimode ? state.multimodeMaxImages : state.count;
  const samples = state.provider === "grok" ? state.history.filter((item) => item.provider === "grok" && item.model === state.imageModel)
    .slice(0, 20).map((item) => item.usage?.grok_cost_usd_ticks).filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0) : [];
  return { variant: "account-count", count, planner: state.provider === "oauth" && state.promptMode !== "direct",
    batch: state.imageLaneControls?.batchN === true && !state.multimode,
    firstAlone: firstRenderGoesAlone(state),
    ticks: samples.length ? Math.round(samples.reduce((sum, value) => sum + value, 0) / samples.length * count) : null,
    prompt: state.prompt };
}

function requestKey(state: AppState): string {
  return JSON.stringify([state.provider, state.imageModel, state.imageToolModel, state.prompt, state.insertedPrompts,
    state.referenceImages, state.selectedElementIds, state.count, state.multimode,
    state.multimodeMaxImages, state.getResolvedSize(), state.quality, state.format, state.promptMode,
    state.outputCompression, state.partialPreview, state.imageLaneControls, state.providerUrlReference,
    state.moderation, state.reasoningEffort, state.webSearchEnabled, state.storyboardActive, state.videoModelSelected,
    state.uiMode, state.activeSessionId, useLaneCooldownState.getState().epoch,
    useMpwStore.getState().enabled, useMpwStore.getState().engine, useMpwStore.getState().models]);
}

export async function confirmAccountCount(get: StoreGet, ask = askConfirm): Promise<boolean> {
  const state = get(), model = accountCountModel(state);
  if (!model || (!model.batch && model.count < 5)) return true;
  const key = requestKey(state);
  if (!await ask(model)) return false;
  if (key !== requestKey(get())) { get().showToast(t("imageLane.changed"), true); return false; }
  return true;
}
