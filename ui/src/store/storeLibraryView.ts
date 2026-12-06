import type { StateCreator } from "zustand";
import type { LibraryTab, LibraryView } from "../types";
import { retireLibraryView } from "./storePersistence";
import type { AppState, LibraryPanels } from "./storeTypes";

/** What the library screen keeps besides which tab it is on: how a tab shows its list, its two side panels, and its current item. */
export type LibraryViewSlice = {
  /**
   * The grid of thumbnails or the viewer (the current item large over a thumbnail strip). The library always opens on the grid, so
   * nothing remembers this; a double click on a thumbnail (or Enter, or a tap on a phone) brings the viewer up.
   */
  libraryView: LibraryView;
  setLibraryView: (view: LibraryView) => void;
  /** Leaves the viewer for the grid and asks the grid to hand the keyboard focus back to the thumbnail that was up. */
  closeLibraryViewer: () => void;
  /** True from `closeLibraryViewer` until the grid has focused the thumbnail (or something else took the focus). */
  libraryFocusReturn: boolean;
  settleLibraryFocus: () => void;
  /**
   * Whether the navigation and the details are open. Both start open from 1280px (a laptop), the way a photo editor keeps its
   * side panels; below that the details start folded, the navigation starts folded on a phone, and opening one folds the other.
   * Not remembered.
   */
  libraryPanels: LibraryPanels;
  setLibraryPanel: (panel: keyof LibraryPanels, open: boolean) => void;
  /** The item each tab has up in the viewer (a file name or an asset id); null follows the first one in the list. Not remembered. */
  librarySelection: Record<Exclude<LibraryTab, "trash">, string | null>;
  setLibrarySelection: (tab: Exclude<LibraryTab, "trash">, key: string | null) => void;
  /** The result the studio had up when the library last opened (or was restored at launch), so only a new pick moves the viewer. Not remembered. */
  libraryStudioSeen: string | null;
};

const PHONE = "(max-width: 800px)";
const NARROW = "(max-width: 1279px)";

function matches(query: string): boolean {
  return typeof window !== "undefined" && window.matchMedia?.(query).matches === true;
}

/** Opening a panel in a window too narrow for both folds the other one, so the picture keeps the room. */
function withPanel(panels: LibraryPanels, panel: keyof LibraryPanels, open: boolean): LibraryPanels {
  const other = panel === "nav" ? "info" : "nav";
  return { ...panels, [panel]: open, ...(open && matches(NARROW) ? { [other]: false } : {}) };
}

function startingPanels(): LibraryPanels {
  return { nav: !matches(PHONE), info: !matches(NARROW) };
}

/**
 * When the window crosses into another width class (a laptop window dragged narrow, a phone rotated), the panels go back to what that
 * width starts with. Otherwise a details sheet opened at laptop width would stay over the phone grid and cover its first row.
 */
function followWidthClass(set: (partial: Partial<LibraryViewSlice>) => void): void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  for (const query of [PHONE, NARROW]) {
    window.matchMedia(query).addEventListener?.("change", () => set({ libraryPanels: startingPanels() }));
  }
}

export const createLibraryViewSlice: StateCreator<AppState, [], [], LibraryViewSlice> = (set) => {
  retireLibraryView();
  followWidthClass(set);
  return {
    libraryView: "grid",
    setLibraryView: (view) => set({ libraryView: view, libraryFocusReturn: false }),
    closeLibraryViewer: () => set({ libraryView: "grid", libraryFocusReturn: true }),
    libraryFocusReturn: false,
    settleLibraryFocus: () => set({ libraryFocusReturn: false }),
    libraryPanels: startingPanels(),
    setLibraryPanel: (panel, open) => set((s) => ({ libraryPanels: withPanel(s.libraryPanels, panel, open) })),
    librarySelection: { results: null, assets: null },
    libraryStudioSeen: null,
    setLibrarySelection: (tab, key) => set((s) => ({ librarySelection: { ...s.librarySelection, [tab]: key } })),
  };
};
