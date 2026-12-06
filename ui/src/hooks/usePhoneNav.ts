import { useCallback, useEffect, useState } from "react";
import type { UIMode } from "../types";

/** The screens that keep a tab of their own on the phone bar. Settings does too; every other destination waits behind "More". */
export const PHONE_PRIMARY: readonly UIMode[] = ["styles", "classic", "photo-edit", "library"];

interface PhoneNavItem {
  readonly mode?: UIMode;
  readonly settingsAction?: boolean;
}

/** Splits the rail items into the phone bar's tabs, the "More" sheet's rows and the settings tab, and owns the sheet's open state. */
export function usePhoneNav<T extends PhoneNavItem>(items: readonly T[], uiMode: UIMode, settingsOpen: boolean) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const primary = PHONE_PRIMARY.flatMap((mode) => items.filter((item) => item.mode === mode));
  const settings = items.filter((item) => item.settingsAction);
  const more = items.filter((item) => !primary.includes(item) && !settings.includes(item));
  const moreActive = !settingsOpen && more.some((item) => item.mode === uiMode);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const toggleSheet = useCallback(() => setSheetOpen((open) => !open), []);
  // A screen change from outside the sheet (browser back, a link) leaves nothing to choose from it.
  useEffect(() => { setSheetOpen(false); }, [uiMode, settingsOpen]);
  return { primary, more, settings, moreActive, sheetOpen, closeSheet, toggleSheet };
}
