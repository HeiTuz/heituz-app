import { create } from "zustand";
import type { GenerateItem } from "../types";
import {
  screenOf,
  sessionSurvives,
  type EditSession,
  type OpenEditSession,
} from "../lib/editSession";
import { runLeaveGuarded } from "../lib/leaveGuard";
import { navigateTo } from "../lib/navigate";
import { EDIT_LAST_FILENAME_STORAGE_KEY } from "./persistenceRegistry";
// Spelled `../store/useAppStore` like every other import of it: the render tests swap the store by that path.
import { useAppStore } from "../store/useAppStore";

export type EditCloseReason = "leave" | "done" | "removed";

export interface EditSessionState {
  session: EditSession | null;
  /** The file last opened for an edit with `open`, for the rail's restore entry. Kept in storage (`EDIT_LAST_FILENAME_STORAGE_KEY`). */
  lastEditFilename: string | null;
  /** Opens the edit on `item` in one step: the leave guard, the selection, the screen, the session. */
  open: OpenEditSession;
  /** Moves a canvas session to a result made inside it; a photo session keeps its photo. */
  retarget: (item: GenerateItem) => void;
  close: (reason: EditCloseReason) => void;
}

function loadLastEditFilename(): string | null {
  try {
    const raw = localStorage.getItem(EDIT_LAST_FILENAME_STORAGE_KEY);
    return raw ? raw : null;
  } catch {
    return null;
  }
}

function saveLastEditFilename(filename: string): void {
  try { localStorage.setItem(EDIT_LAST_FILENAME_STORAGE_KEY, filename); } catch { /* best-effort: storage may be unavailable or over quota */ }
}

let unwatchScreen: (() => void) | null = null;

/**
 * A session lasts while its own screen is on show (`sessionSurvives`): another screen ends it, the settings page only covers it.
 * The app store is watched from the moment a session opens until it closes, never at module load.
 */
function watchScreen(): void {
  unwatchScreen?.();
  unwatchScreen = useAppStore.subscribe((state, previous) => {
    if (state.uiMode === previous.uiMode && state.settingsOpen === previous.settingsOpen) return;
    const { session, close } = useEditSession.getState();
    if (session && !sessionSurvives(session, state.uiMode, state.settingsOpen)) close("leave");
  });
}

/** The canvas opens at the default view, as the canvas always has. */
function resetCanvasView(): void {
  useAppStore.setState({ canvasZoom: 1, canvasPanX: 0, canvasPanY: 0 });
}

/**
 * The other stores are read inside functions only: this module is imported by the history store, which `useAppStore` imports.
 * `useEditSession` is not reactive state of the app store, so nothing here may run at module load.
 */
export const useEditSession = create<EditSessionState>((set, get) => ({
  session: null,
  lastEditFilename: loadLastEditFilename(),

  open: (item, { surface, origin }) => runLeaveGuarded(() => {
    const returnTo = useAppStore.getState().uiMode;
    useAppStore.getState().selectHistory(item);
    navigateTo(screenOf(surface));
    if (surface === "canvas") resetCanvasView();
    set({ session: { target: item, surface, origin, returnTo }, lastEditFilename: item.filename ?? get().lastEditFilename });
    watchScreen();
    if (item.filename) saveLastEditFilename(item.filename);
  }),

  retarget: (item) => {
    const session = get().session;
    if (session?.surface !== "canvas") return;
    set({ session: { ...session, target: item } });
  },

  close: () => {
    unwatchScreen?.();
    unwatchScreen = null;
    if (get().session) set({ session: null });
  },
}));

export const selectCanvasSessionOpen = (state: EditSessionState): boolean => state.session?.surface === "canvas";

/**
 * The canvas viewer's "open" and "close": module-level so their identity never changes between renders. Opening is the one guarded step
 * (`open`) on the result that is current, so the file is remembered for the rail like every other way into an edit; a no-op without one.
 */
export const openViewerSession = (): void => {
  const item = useAppStore.getState().currentImage;
  if (item) void useEditSession.getState().open(item, { surface: "canvas", origin: "create" });
};
export const closeViewerSession = (): void => useEditSession.getState().close("done");
