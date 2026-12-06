import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { scrollToReveal, stripRange, type StripRange } from "./filmstrip";

const OVERSCAN = 6;
/** Width assumed before the strip is measured (and when it cannot be, as in a server render). */
const FIRST_VIEWPORT = 800;

/** The strip's visible width, kept current as the window changes. */
function useViewportWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(FIRST_VIEWPORT);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth || FIRST_VIEWPORT);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** A plain mouse wheel (and a trackpad's vertical swipe) pans the strip sideways. Added natively because React's wheel listener is passive and could not keep the page from taking the same event. */
function useSidewaysWheel(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      node.scrollLeft += event.deltaY;
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [ref]);
}

/**
 * The scroll side of the thumbnail strip: which slice of a long list to draw, and the strip kept on the current item. The scroll
 * position is quantized to whole thumbnails before it is stored, so scrolling re-renders only when the slice changes.
 */
export function useStripScroll(count: number, index: number, pitch: number, gap: number) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState(0);
  const viewport = useViewportWidth(scrollRef);
  const placed = useRef(false);
  useSidewaysWheel(scrollRef);

  const onScroll = useCallback(() => {
    const node = scrollRef.current;
    if (node) setOffset(Math.floor(node.scrollLeft / pitch) * pitch);
  }, [pitch]);

  // The first time the current item is centred (the strip may open far down a long list); after that the strip moves only as
  // far as needed to keep it in view.
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || index < 0) return;
    const wide = node.clientWidth || viewport;
    const target = placed.current
      ? scrollToReveal(node.scrollLeft, wide, index, pitch, gap)
      : Math.max(0, index * pitch - (wide - (pitch - gap)) / 2);
    placed.current = true;
    if (Math.abs(target - node.scrollLeft) >= 1) node.scrollLeft = target;
    setOffset(Math.floor(node.scrollLeft / pitch) * pitch);
  }, [index, pitch, gap, viewport]);

  const range: StripRange = stripRange(offset, viewport, count, pitch, OVERSCAN);
  return { scrollRef, onScroll, range };
}
