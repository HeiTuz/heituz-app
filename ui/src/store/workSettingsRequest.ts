import { create } from "zustand";
import { WORK_SETTINGS_SEEN_STORAGE_KEY } from "./persistenceRegistry";

/**
 * What a request to open the work defaults carries: `first` is the first-create variant (confirm before the very first run that has no plan
 * dialog), and `then` is what goes on once the person has saved or skipped it (the run they pressed generate for).
 */
export interface WorkSettingsRequest {
  readonly first: boolean;
  readonly then: (() => void) | null;
}

/**
 * "Open the work defaults" as a request the app shell answers. The first-create plan dialog asks for it from its "change settings" button
 * (after it has closed itself without sending anything), a first create that has no plan dialog (multimode, a classic request, a video)
 * asks for it before it is sent, and the shell owns the dialog and the address it writes, so the callers only ask.
 */
export const useWorkSettingsRequest = create<{ pending: WorkSettingsRequest | null }>(() => ({ pending: null }));

export function requestWorkSettings(options: { readonly first?: boolean; readonly then?: () => void } = {}): void {
  useWorkSettingsRequest.setState({ pending: { first: options.first === true, then: options.then ?? null } });
}

/** The shell's answer: the request, once for each request. */
export function takeWorkSettingsRequest(): WorkSettingsRequest | null {
  const { pending } = useWorkSettingsRequest.getState();
  if (!pending) return null;
  useWorkSettingsRequest.setState({ pending: null });
  return pending;
}

/**
 * Whether the person has seen the work defaults: the first plan they confirm (or the defaults dialog they saved) says so, once, under the
 * old key. Until then the plan dialog carries the defaults at its top and "don't ask again" is not honoured (plan v2 O1). A device that
 * cannot be read says "not seen" until this window has marked it: the plan is shown again rather than skipped, and a first create that
 * waits on the defaults dialog is never asked twice in one window.
 */
let seenThisWindow = false;
export function workDefaultsSeen(): boolean {
  try {
    return localStorage.getItem(WORK_SETTINGS_SEEN_STORAGE_KEY) === "1";
  } catch {
    return seenThisWindow;
  }
}

export function markWorkDefaultsSeen(): void {
  seenThisWindow = true;
  try {
    localStorage.setItem(WORK_SETTINGS_SEEN_STORAGE_KEY, "1");
  } catch {
    /* the plan is shown again next time; nothing is lost */
  }
}
