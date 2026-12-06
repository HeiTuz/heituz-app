import { navigateGuarded } from "../../lib/navigate";
import { railEditEntry, railNavigate } from "../../lib/railNavigate";
import { useAppStore } from "../../store/useAppStore";
import type { RailItem } from "./railItems";

/**
 * What pressing a rail item does, for the desktop rail and the phone bar alike. A screen goes through `railNavigate` (a screen holding
 * unapplied work asks first; an open edit session ends), "edit" restores the last photo (`railEditEntry`), settings toggles over the
 * screen underneath, and the "needs a check" item opens or closes the hold sheet.
 */
export function pressRailItem(item: RailItem): void {
  const { uiMode, settingsOpen, holdCenterOpen, openHoldCenter, closeHoldCenter } = useAppStore.getState();
  if (item.attentionAction) { (holdCenterOpen ? closeHoldCenter : openHoldCenter)(); return; }
  if (item.settingsAction) { void navigateGuarded(settingsOpen ? uiMode : "settings"); return; }
  if (item.mode === "photo-edit") { void railEditEntry(); return; }
  if (item.mode) void railNavigate(item.mode);
}
