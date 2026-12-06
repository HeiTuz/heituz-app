import { useCallback, useRef, type KeyboardEvent, type TouchEvent } from "react";
import { neighbourOf, positionOf, resultForKey, swipeStep, type PagerStep } from "./agentResultPaging";
import type { AgentImageHandle } from "./agentTypes";

type Paging = {
  position: { index: number; count: number } | null;
  previousId: string | null;
  nextId: string | null;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /** Spread on the preview so a sideways drag moves to the neighbouring result. */
  swipe: { onTouchStart: (event: TouchEvent<HTMLElement>) => void; onTouchEnd: (event: TouchEvent<HTMLElement>) => void };
};

/** Moving between the conversation's results from the result on screen: keys, the previous/next buttons, a swipe. */
export function useAgentResultPaging(images: readonly AgentImageHandle[], currentId: string | null, onView: (imageId: string) => void): Paging {
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    const next = resultForKey(images, currentId, event.key);
    if (!next) return;
    event.preventDefault();
    onView(next);
  }, [currentId, images, onView]);

  const onTouchStart = useCallback((event: TouchEvent<HTMLElement>) => {
    // Two fingers are a pinch, not a swipe.
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, []);

  const onTouchEnd = useCallback((event: TouchEvent<HTMLElement>) => {
    const start = touchStart.current;
    const touch = event.changedTouches[0];
    touchStart.current = null;
    if (!start || !touch) return;
    const step: PagerStep | null = swipeStep(touch.clientX - start.x, touch.clientY - start.y);
    const next = step === null ? null : neighbourOf(images, currentId, step);
    if (next) onView(next);
  }, [currentId, images, onView]);

  return {
    position: positionOf(images, currentId),
    previousId: neighbourOf(images, currentId, -1),
    nextId: neighbourOf(images, currentId, 1),
    onKeyDown,
    swipe: { onTouchStart, onTouchEnd },
  };
}
