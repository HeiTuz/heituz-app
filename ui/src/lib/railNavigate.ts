import { useAppStore } from "../store/useAppStore";
import { useEditSession } from "../store/storeEditSession";
import type { UIMode } from "../types";
import { railRestoreTarget } from "./editSession";
import { runLeaveGuarded } from "./leaveGuard";
import { navigateGuarded, navigateTo } from "./navigate";

/**
 * The rail's way to a screen. Without an edit session it is `navigateGuarded` (a screen holding unapplied work asks first; staying
 * asks nothing). With one open, pressing any rail entry ends it, so it always asks the screen first: "create" on the create screen
 * leaves the canvas for the form instead of doing nothing (F7). The settings page is not a screen and does not come through here.
 */
export function railNavigate(target: UIMode): Promise<boolean> {
  const { session, close } = useEditSession.getState();
  if (!session) return navigateGuarded(target);
  return runLeaveGuarded(() => { navigateTo(target); close("leave"); });
}

/**
 * The rail's "edit" entry: the photo last edited comes back as it was left, and without one (nothing remembered, or it left the
 * history) the screen opens on its picker. Already on the edit screen it keeps what it shows: "another photo" is the picker's way.
 */
export function railEditEntry(): Promise<boolean> {
  const { uiMode, history } = useAppStore.getState();
  if (uiMode === "photo-edit") return navigateGuarded("photo-edit");
  const { open, lastEditFilename } = useEditSession.getState();
  const photo = railRestoreTarget(lastEditFilename, history);
  return photo ? open(photo, { surface: "photo", origin: "rail" }) : railNavigate("photo-edit");
}
