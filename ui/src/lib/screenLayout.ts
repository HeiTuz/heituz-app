import type { UIMode } from "../types";

/**
 * Which parts of the shell a screen has around it. `App` used to work this out with a chain of `isXMode` comparisons in several places;
 * it is one table now, read by `screenLayoutOf`, so a new screen is one row. (The sidebar column, the history strip and the phone top
 * bar were in that chain too; no screen ever drew them, so they are gone.)
 * Pure: the mode is the normalized one (`normalizeUIMode`), `settingsOpen` is the settings screen laid over it, `isMobile` the phone layout.
 */
export interface ScreenLayout {
  /** The create form fills the screen (`app--create`). */
  readonly create: boolean;
  /** The grid has no sidebar column (`app--no-sidebar`). */
  readonly noSidebar: boolean;
  /** The right panel (builder, library, history tabs) is mounted. Never on a phone. */
  readonly rightPanel: boolean;
}

/**
 * The settings are a screen laid over the mode underneath, and they only change what the create screen has: the form gives way and the
 * right panel comes back. Every other mode keeps its own row while the settings are open.
 */
type ShellKey = UIMode | "settings-over-classic";

const SCREEN_LAYOUT: Record<ShellKey, ScreenLayout> = {
  classic: { create: true, noSidebar: true, rightPanel: false },
  "settings-over-classic": { create: false, noSidebar: false, rightPanel: true },
  home: { create: false, noSidebar: true, rightPanel: false },
  styles: { create: false, noSidebar: true, rightPanel: false },
  "photo-edit": { create: false, noSidebar: true, rightPanel: false },
  node: { create: false, noSidebar: true, rightPanel: true },
  agent: { create: false, noSidebar: true, rightPanel: false },
  library: { create: false, noSidebar: true, rightPanel: false },
  "asset-gen": { create: false, noSidebar: true, rightPanel: false },
};

/** The shell around a screen. A phone has no right panel whatever the screen is. */
export function screenLayoutOf(uiMode: UIMode, settingsOpen: boolean, isMobile: boolean): ScreenLayout {
  const row = SCREEN_LAYOUT[uiMode === "classic" && settingsOpen ? "settings-over-classic" : uiMode];
  return isMobile && row.rightPanel ? { ...row, rightPanel: false } : row;
}
