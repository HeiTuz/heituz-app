import type { StateCreator } from "zustand";
import type { AppState } from "./storeTypes";

/** What the home screen shows: the start screen, or the full list of style presets that opens from its "more" button (`#presets`). */
export type HomeView = "start" | "presets";

export type HomeViewSlice = {
  /** Not remembered: the home screen always opens on the start screen, and `#presets` is how the other one is reached. */
  homeView: HomeView;
  setHomeView: (view: HomeView) => void;
};

export const createHomeViewSlice: StateCreator<AppState, [], [], HomeViewSlice> = (set) => ({
  homeView: "start",
  setHomeView: (homeView) => set({ homeView }),
});
