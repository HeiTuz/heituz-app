import { useEffect } from "react";
import type { MutableRefObject, RefObject } from "react";
import { ANCHOR_ORDER, type SettingsTab } from "./settingsTabs";

/** Only the top part of the page counts as "where the reader is": a block is current while it reaches into this top band. */
const TOP_BAND_MARGIN = "0px 0px -75% 0px";

/**
 * Watches the blocks the tabs stand for and says which of them the reader is at: the last one, in page order, that reaches into the top
 * band of the content. While `quiet` (right after a jump) it only keeps count; the check it makes is put in `judge`, so the jump can ask
 * for it again when its quiet time ends.
 */
export function useTabObserver(
  contentRef: RefObject<HTMLElement | null>,
  tabs: readonly SettingsTab[],
  quiet: MutableRefObject<boolean>,
  judge: MutableRefObject<(() => void) | null>,
  onCurrent: (anchorId: string) => void,
): void {
  useEffect(() => {
    const root = contentRef.current;
    if (!root || typeof IntersectionObserver !== "function") return;
    const shown = new Set(tabs.flatMap((tab) => tab.anchors));
    const order = ANCHOR_ORDER.filter((id) => shown.has(id));
    const inBand = new Set<string>();
    const judgeNow = () => {
      const current = [...order].reverse().find((id) => inBand.has(id));
      if (current) onCurrent(current);
    };
    judge.current = judgeNow;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inBand.add(entry.target.id);
          else inBand.delete(entry.target.id);
        }
        if (!quiet.current) judgeNow();
      },
      { root, rootMargin: TOP_BAND_MARGIN, threshold: 0 },
    );
    for (const id of order) {
      const element = document.getElementById(id);
      if (element && root.contains(element)) observer.observe(element);
    }
    return () => {
      observer.disconnect();
      judge.current = null;
    };
  }, [contentRef, judge, onCurrent, quiet, tabs]);
}
