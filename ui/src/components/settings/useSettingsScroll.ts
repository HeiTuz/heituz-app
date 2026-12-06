import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { SettingsSection } from "../../types";
import { sectionOfAnchor, tabOfAnchor, tabOfSection, type SettingsTab, type SettingsTabId } from "./settingsTabs";
import { useScrollJump } from "./useScrollJump";
import { useTabObserver } from "./useTabObserver";

export interface SettingsScroll {
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly activeTab: SettingsTabId;
  readonly goToTab: (tab: SettingsTab) => void;
}

/**
 * The scrolling of the settings page: which tab is current, the jump a tab makes, and the landing at a section when an opener
 * (`openSettings("providers")`) asked for one. Only the content scrolls, never the page, so a jump is `scrollTo` on that container.
 * The tab that is current follows what the reader sees (useTabObserver).
 */
export function useSettingsScroll(tabs: readonly SettingsTab[]): SettingsScroll {
  const active = useAppStore((s) => s.activeSettingsSection);
  const setActive = useAppStore((s) => s.setActiveSettingsSection);
  const contentRef = useRef<HTMLElement | null>(null);
  const judge = useRef<(() => void) | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() => tabOfSection(active));
  const { quiet, jumpTo } = useScrollJump(contentRef, judge);

  /** The section the tabs or the scroll itself made current last, so a change that came from elsewhere (an opener) is told apart. */
  const chosenHere = useRef<SettingsSection | null>(null);
  const markActive = useCallback((section: SettingsSection) => {
    chosenHere.current = section;
    setActive(section);
  }, [setActive]);

  const onCurrent = useCallback((anchorId: string) => {
    const tab = tabOfAnchor(anchorId);
    if (!tab) return;
    setActiveTab(tab);
    const section = sectionOfAnchor(anchorId);
    if (section) markActive(section);
  }, [markActive]);
  useTabObserver(contentRef, tabs, quiet, judge, onCurrent);

  const goToTab = useCallback((tab: SettingsTab) => {
    const anchor = tab.anchors[0];
    setActiveTab(tab.id);
    const section = sectionOfAnchor(anchor);
    if (section) markActive(section);
    // A tab press is a move the keyboard follows: the focus goes to the block, so Tab continues from there and the page does not scroll back.
    jumpTo(anchor, { focus: true });
  }, [jumpTo, markActive]);

  // Opened at a section (openSettings("providers") from a readiness popup or the Comfy controls): land on it, not at the top.
  // A layout effect, so it runs before the passive effect of a block that was asked for focus (settingsFocusRequest.ts): that
  // block scrolls itself into view afterwards, and this scroll to the section's top cannot undo it.
  useLayoutEffect(() => {
    if (chosenHere.current === active) return;
    setActiveTab(tabOfSection(active));
    jumpTo(active);
  }, [active, jumpTo]);

  return { contentRef, activeTab, goToTab };
}
