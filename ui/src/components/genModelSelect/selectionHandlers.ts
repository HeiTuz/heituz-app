import type { Provider } from "../../types";
import { deriveComfyDisplay } from "../../lib/comfyDisplay";
import { getLaneCatalogSnapshot } from "../../lib/laneCatalog";
import { CORE_PREFIX, isNamedLane } from "../../lib/laneRows";
import { COMFY_VIDEO_PREFIX, EFFORT_PREFIX, VIDEO_PREFIX } from "../../lib/modelRows";
import type { ReasoningEffort } from "../../lib/reasoning";
import { useAppStore } from "../../store/useAppStore";
import { creditLaneLocked } from "../../lib/modelRowChips";
import type { CreditSurfaceState } from "../../lib/creditPlanModel";

/** What the selects change when a row is picked. The lane and model selects each call one function here. */
export interface SelectionActions {
  setProvider(provider: Provider): void;
  setImageModel(model: Parameters<ReturnType<typeof useAppStore.getState>["setImageModel"]>[0]): void;
  selectVideoModel(model: string): void;
  setComfyWorkflow(id: string | null): void;
  setComfyVideoWorkflow(id: string | null): void;
  setReasoningEffort(effort: ReasoningEffort): void;
}

export interface ProviderChange {
  readonly setProvider: (provider: Provider) => void;
  /** The credit state of the shared read, for the lock on a credit lane; left out, the newest shared read decides. */
  readonly creditState?: CreditSurfaceState;
}

export function changeProvider(value: string, deps: ProviderChange): void {
  if (!value.startsWith(CORE_PREFIX)) return;
  const laneId = value.slice(CORE_PREFIX.length);
  // Guard the cast: Provider is a generated literal union, and an id the label map does not know is one setProviderImpl
  // cannot route either.
  if (!isNamedLane(laneId)) return;
  if (creditLaneLocked(laneId, useAppStore.getState().modelCapabilities, deps.creditState)) return;
  // Picking a row only picks it. The way to connect an account is a button beside the selects (ConnectAccountAction), not a
  // side effect of this change event, which a keyboard can fire just by moving through the closed list.
  deps.setProvider(laneId as Provider);
}

export interface ModelChange extends SelectionActions {
  readonly creditState?: CreditSurfaceState;
  /** The lane the picked row was listed under; a change since then drops the pick. */
  readonly provider: string;
}

function changeComfyModel(value: string, deps: ModelChange): void {
  const video = value.startsWith(COMFY_VIDEO_PREFIX);
  const id = video ? value.slice(COMFY_VIDEO_PREFIX.length) : value;
  const display = deriveComfyDisplay(getLaneCatalogSnapshot(), video ? { comfyVideoWorkflow: id } : { comfyWorkflow: id });
  if (!display.selectedAvailable) return;
  if (video) deps.setComfyVideoWorkflow(id);
  else deps.setComfyWorkflow(id || null);
}

export function changeModel(value: string, deps: ModelChange): void {
  const current = useAppStore.getState();
  if (current.provider !== deps.provider) return;
  if (creditLaneLocked(current.provider, current.modelCapabilities, deps.creditState)) return;
  if (current.provider === "comfy") return changeComfyModel(value, deps);
  if (value.startsWith(COMFY_VIDEO_PREFIX)) return;
  if (value.startsWith(EFFORT_PREFIX)) return deps.setReasoningEffort(value.slice(EFFORT_PREFIX.length) as ReasoningEffort);
  if (value.startsWith(VIDEO_PREFIX)) return deps.selectVideoModel(value.slice(VIDEO_PREFIX.length));
  deps.setImageModel(value as Parameters<SelectionActions["setImageModel"]>[0]);
}

export interface SelectionHandlerInput {
  readonly selection: SelectionActions & { readonly provider: string };
  readonly creditState?: CreditSurfaceState;
}

/** The callbacks of the two selects. */
export function selectionHandlersOf({ selection, creditState }: SelectionHandlerInput) {
  const state = creditState === undefined ? {} : { creditState };
  return {
    onProviderChange: (value: string) => changeProvider(value, { setProvider: selection.setProvider, ...state }),
    onModelChange: (value: string) => changeModel(value, { ...selection, ...state }),
  };
}
