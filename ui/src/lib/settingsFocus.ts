import { navigateTo } from "./navigate";
import { runLeaveGuarded } from "./leaveGuard";
import { useAppStore } from "../store/useAppStore";
import { useSettingsFocus, type AccountFocusTarget } from "./settingsFocusRequest";

/**
 * Opens the account section of the settings and asks for focus on one of its blocks (see settingsFocusRequest.ts). Leaving a screen that
 * holds work that has not been applied asks first, as the rail's settings item does: a button in the shell or the command menu must not
 * throw that work away. From the settings page itself nothing is left, so nothing is asked.
 */
export function openAccountSettings(target: AccountFocusTarget): void {
  const open = (): void => {
    useSettingsFocus.getState().request(target);
    navigateTo("settings", "account");
  };
  if (useAppStore.getState().settingsOpen) { open(); return; }
  void runLeaveGuarded(open);
}
