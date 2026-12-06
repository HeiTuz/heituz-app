import { create } from "zustand";
import type { PresetFeedItemView } from "../../../shared/preset/feedTypes";
import { openPresets } from "../lib/navigate";
import { useAppStore } from "./useAppStore";

/**
 * The preset whose details are open on the presets screen. A card on home sets it before the screen opens, so the details are up
 * as soon as the list is; the screen itself sets it from its own cards. Not remembered and not part of the address.
 */
export const usePresetDetail = create<{ preset: PresetFeedItemView | null }>(() => ({ preset: null }));

export function showPresetDetail(preset: PresetFeedItemView | null): void {
  usePresetDetail.setState({ preset });
}

/** Home's card: the list screen with this preset's details on top of it. */
export function openPresetFromHome(preset: PresetFeedItemView): void {
  openPresets();
  showPresetDetail(preset);
}

const onPresetsScreen = (state: { uiMode: string; homeView: string }): boolean => state.uiMode === "home" && state.homeView === "presets";

// Whatever takes the app off the presets screen (a link, the address, an error opening settings) closes the details with it, so they
// do not come back on the next visit.
useAppStore.subscribe((state) => {
  if (!onPresetsScreen(state) && usePresetDetail.getState().preset !== null) showPresetDetail(null);
});
