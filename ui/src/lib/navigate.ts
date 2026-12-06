import { useAppStore } from "../store/useAppStore";
import { runLeaveGuarded } from "./leaveGuard";
import { t } from "../i18n";
import type { HomeView } from "../store/storeHomeView";
import type { LibraryTab, SettingsSection, UIMode } from "../types";

/**
 * Where the app is, as the address bar says it. Every mode switch goes through `navigateTo`, which changes the screen and
 * writes the hash with `replaceState` (the address never grows history entries of its own). Whatever changes the screen
 * some other way (closing settings, an error toast opening settings) is followed by
 * `installRouteSync`, so the hash always names the screen on show, a reload comes back to it, and a hash edited by hand or
 * by Back moves the app there. The library is a screen like the others; its tab is part of the address (`#library` is the
 * generated results, `#library/trash` the trash). `#presets` is the home screen's list of style presets: a view of home, not a
 * mode of its own (the rail keeps "home" lit).
 */

export type RouteTarget = UIMode | "settings";

type Route =
  | { readonly kind: "mode"; readonly mode: UIMode; readonly tab?: LibraryTab; readonly homeView?: HomeView }
  | { readonly kind: "settings" };

interface RouteState {
  readonly uiMode: UIMode;
  readonly settingsOpen: boolean;
  readonly libraryTab: LibraryTab;
  readonly homeView: HomeView;
}

export const MODE_TO_HASH: Readonly<Record<UIMode, string>> = {
  home: "#home",
  classic: "#create",
  node: "#node",
  agent: "#agent",
  library: "#library",
  "asset-gen": "#asset-gen",
  "photo-edit": "#photo-edit",
  styles: "#styles",
};

const SETTINGS_HASH = "#settings";
const LIBRARY_TRASH_HASH = "#library/trash";
const PRESETS_HASH = "#presets";
/** The work-defaults dialog pushes this entry itself; while it is open the hash is its, not the screen's. */
const WORK_SETTINGS_HASH = "#work-settings";
/** Older spellings that still open a screen. `#canvas` is a sub-state of the create screen. */
const HASH_ALIASES: Readonly<Record<string, UIMode>> = { "#canvas": "classic" };

const HASH_TO_MODE = new Map<string, UIMode>(
  (Object.entries(MODE_TO_HASH) as Array<[UIMode, string]>).map(([mode, hash]) => [hash, mode]),
);

export function routeOfHash(hash: string): Route | null {
  if (hash === SETTINGS_HASH) return { kind: "settings" };
  if (hash === MODE_TO_HASH.library) return { kind: "mode", mode: "library", tab: "results" };
  if (hash === LIBRARY_TRASH_HASH) return { kind: "mode", mode: "library", tab: "trash" };
  if (hash === PRESETS_HASH) return { kind: "mode", mode: "home", homeView: "presets" };
  const mode = HASH_TO_MODE.get(hash) ?? HASH_ALIASES[hash];
  return mode ? { kind: "mode", mode } : null;
}

/** The hash of what is on screen, topmost first: the settings page covers the mode. */
export function hashOfState(state: RouteState): string {
  if (state.settingsOpen) return SETTINGS_HASH;
  if (state.uiMode === "library" && state.libraryTab === "trash") return LIBRARY_TRASH_HASH;
  if (state.uiMode === "home" && state.homeView === "presets") return PRESETS_HASH;
  return MODE_TO_HASH[state.uiMode];
}

function writeHash(hash: string): void {
  if (window.location.hash !== hash) window.history.replaceState(null, "", hash);
}

function applyRoute(route: Route, section?: SettingsSection): void {
  const store = useAppStore.getState();
  if (route.kind === "settings") {
    if (!store.settingsOpen || section) store.openSettings(section);
    return;
  }
  if (store.settingsOpen) store.closeSettings();
  if (store.uiMode !== route.mode) store.setUIMode(route.mode);
  if (route.tab && store.libraryTab !== route.tab) store.setLibraryTab(route.tab);
  // Opening home any other way is the start screen; only `#presets` (or the "more" button) shows the list.
  if (route.mode === "home" && store.homeView !== (route.homeView ?? "start")) store.setHomeView(route.homeView ?? "start");
}

/** `navigateTo` for the rail: a screen holding unapplied work is asked first. Staying on the same screen asks nothing. */
export function navigateGuarded(target: RouteTarget, section?: SettingsSection): Promise<boolean> {
  const { uiMode, settingsOpen } = useAppStore.getState();
  const staying = target === "settings" ? settingsOpen : !settingsOpen && target === uiMode;
  if (staying) { navigateTo(target, section); return Promise.resolve(true); }
  return runLeaveGuarded(() => navigateTo(target, section));
}

/** Opens a mode or the settings page (at `section`), and says so in the address. */
export function navigateTo(target: RouteTarget, section?: SettingsSection): void {
  const route: Route = target === "settings" ? { kind: "settings" } : { kind: "mode", mode: target };
  applyRoute(route, section);
  // A mode that is switched off falls back to another one: the hash names the screen that really opened.
  writeHash(hashOfState(useAppStore.getState()));
}

/** Opens the list of style presets (`#presets`), the screen behind home's "more" button. */
export function openPresets(): void {
  applyRoute({ kind: "mode", mode: "home", homeView: "presets" });
  writeHash(hashOfState(useAppStore.getState()));
}

/** Opens the library on one of its tabs; `navigateTo("library")` opens it on the tab it was left on. */
export function openLibrary(tab: LibraryTab): void {
  applyRoute(tab === "assets" ? { kind: "mode", mode: "home" } : { kind: "mode", mode: "library", tab });
  writeHash(hashOfState(useAppStore.getState()));
}

/**
 * Keeps the address and the app together. At start the hash wins over what was stored (a reload or a pasted link comes back
 * to the same screen); without one the address takes the app's screen. Returns the function that detaches it.
 */
export function installRouteSync(): () => void {
  let retiredAddressNotified = false;
  const follow = (runtime = false): void => {
    const hash = window.location.hash;
    const route = routeOfHash(hash);
    const go = (): void => {
      // Unknown addresses fall back to home; empty hashes and the work-defaults dialog do not name a screen.
      if (route) { applyRoute(route); return; }
      if (hash === "" || hash === "#" || hash === WORK_SETTINGS_HASH) return;
      applyRoute({ kind: "mode", mode: "home", homeView: "start" });
      writeHash(hashOfState(useAppStore.getState()));
      if ((hash === "#assets" || hash === "#library/assets") && !retiredAddressNotified) {
        retiredAddressNotified = true;
        useAppStore.getState().showToast(t("toast.retiredAddress"));
      }
    };
    if (runtime && hash !== "" && hash !== "#" && hash !== WORK_SETTINGS_HASH
      && hash !== hashOfState(useAppStore.getState())) {
      void runLeaveGuarded(go).then(() => writeHash(hashOfState(useAppStore.getState())));
    } else go();
  };
  follow();
  const initial = window.location.hash;
  if (initial === "" || initial === "#" || initial === WORK_SETTINGS_HASH || routeOfHash(initial)) {
    writeHash(hashOfState(useAppStore.getState()));
  }
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (state.uiMode === previous.uiMode && state.settingsOpen === previous.settingsOpen
      && state.libraryTab === previous.libraryTab && state.homeView === previous.homeView) return;
    if (window.location.hash === WORK_SETTINGS_HASH) return;
    writeHash(hashOfState(state));
  });
  const onAddress = () => follow(true);
  window.addEventListener("popstate", onAddress);
  window.addEventListener("hashchange", onAddress);
  return () => {
    unsubscribe();
    window.removeEventListener("popstate", onAddress);
    window.removeEventListener("hashchange", onAddress);
  };
}
