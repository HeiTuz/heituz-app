import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject, RefObject } from "react";

/** How long after a jump the scroll watcher stays quiet, so the jump's own scroll does not move the current tab. */
const JUMP_QUIET_MS = 120;

export interface JumpOptions {
  /** Moves keyboard focus to the block that was jumped to, so the next Tab continues from there and not from the tab that was pressed. */
  readonly focus?: boolean;
}

export interface ScrollJump {
  /** True during the quiet time after a jump. */
  readonly quiet: MutableRefObject<boolean>;
  /** Scrolls the content container, and only it, so the element with this id is at its top edge (less the element's scroll margin). */
  readonly jumpTo: (anchorId: string, options?: JumpOptions) => void;
}

/** Puts focus on a block that is not a control (a section): it takes a tabindex of -1 for that, and the page is not scrolled again. */
function focusBlock(target: HTMLElement): void {
  if (!target.hasAttribute("tabindex") && !target.matches("a[href], button, input, select, textarea, summary")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

/**
 * The jump a tab or an opener makes within the settings content. After it the watcher stays quiet for a moment; a scroll that went on
 * past the jump during that time is judged once when the quiet ends (`judge`), because the watcher heard nothing while it was quiet.
 */
export function useScrollJump(contentRef: RefObject<HTMLElement | null>, judge: RefObject<(() => void) | null>): ScrollJump {
  const timer = useRef<number | null>(null);
  const quiet = useRef(false);
  const jumpTop = useRef(0);

  const jumpTo = useCallback((anchorId: string, options?: JumpOptions) => {
    quiet.current = true;
    const content = contentRef.current;
    const target = document.getElementById(anchorId);
    if (content && target && content.contains(target)) {
      const scrollMarginTop = Number.parseFloat(window.getComputedStyle(target).scrollMarginTop) || 0;
      const gap = target.getBoundingClientRect().top - content.getBoundingClientRect().top;
      content.scrollTo({ top: content.scrollTop + gap - scrollMarginTop, behavior: "auto" });
      jumpTop.current = content.scrollTop;
      if (options?.focus) focusBlock(target);
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      quiet.current = false;
      timer.current = null;
      // Only a scroll that went on past the jump is judged: the jump itself already chose its tab.
      if (content && Math.abs(content.scrollTop - jumpTop.current) > 2) judge.current?.();
    }, JUMP_QUIET_MS);
  }, [contentRef, judge]);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  return { quiet, jumpTo };
}
