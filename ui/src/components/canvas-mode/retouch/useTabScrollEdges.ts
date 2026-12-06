import { useEffect, type RefObject, type WheelEvent } from "react";

/** Marks a sideways-scrolling row with data-more-before / data-more-after while tabs sit past an edge, so CSS can show a fade. */
export function useTabScrollEdges(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const row = ref.current;
    if (!row) return undefined;
    const update = () => {
      row.toggleAttribute("data-more-before", row.scrollLeft > 2);
      row.toggleAttribute("data-more-after", row.scrollLeft + row.clientWidth < row.scrollWidth - 2);
    };
    update();
    row.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(row);
    return () => {
      row.removeEventListener("scroll", update);
      resize.disconnect();
    };
  }, [ref]);
}

/** A mouse wheel turns the row sideways only while the row overflows (narrow windows); wrapped rows ignore it. */
export function wheelAcrossTabs(event: WheelEvent<HTMLElement>): void {
  const row = event.currentTarget;
  if (row.scrollWidth <= row.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  row.scrollLeft += event.deltaY;
}
