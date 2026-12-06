import { useCallback, useEffect, useSyncExternalStore } from "react";
import { desktopBridge } from "../lib/desktopShell";

const STORAGE_KEY = "imggen2.sidebarCollapsed";

/** The icon rail is the default: only a person who opened the rail ("0") finds it open. */
function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeSidebarCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Storage unavailable (private mode): collapse still applies for this session.
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

// One value for the whole shell: the top strip's toggle, the keyboard shortcut and the rail all read and write it.
let collapsed = readSidebarCollapsed();
const listeners = new Set<() => void>();

function setSidebarCollapsed(next: boolean): void {
  if (next === collapsed) return;
  collapsed = next;
  writeSidebarCollapsed(next);
  for (const listener of listeners) listener();
}

function subscribeSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const readCurrent = (): boolean => collapsed;

/** The rail's state: icon-only (collapsed, the default) or open with its section titles. Shared by every caller; the toggle and the setter are stable. */
export function useSidebarCollapse() {
  const value = useSyncExternalStore(subscribeSidebar, readCurrent, () => true);
  const toggle = useCallback(() => setSidebarCollapsed(!collapsed), []);
  return { collapsed: value, toggle, setCollapsed: setSidebarCollapsed };
}

/** Cmd/Ctrl+B toggles the rail. It stays desktop-shell-only so a browser session keeps Ctrl/Cmd+B for its bookmark bar. Mount it once (the shell). */
export function useSidebarShortcut(toggle: () => void) {
  useEffect(() => {
    if (!desktopBridge()) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "b") return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
}

/** Cmd/Ctrl+Alt+B mirrors the sidebar shortcut for the right panel. The Alt
    modifier keeps it off the browser's bookmark bindings, so it works inside
    and outside the desktop shell. */
export function useRightPanelShortcut(togglePanel: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "b") return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      togglePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel]);
}
