import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useLazyGalleryTiles } from "./useLazyGalleryTiles";

/**
 * The grid's scroll: the selected tile is centred when the grid opens (coming back from the viewer, say), and any other
 * re-render keeps the scroll position it had. Selecting a tile with a click does not move the grid under the pointer.
 */
export function useGalleryScrollMemory(layoutKey: string, selectedKey: string | null) {
  const scrollRef = useRef<HTMLDivElement | null>(null), itemRefs = useRef<Record<string, HTMLElement | null>>({});
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef(0);
  const previousViewRef = useRef<{ open: boolean; selectedKey: string | null }>({ open: false, selectedKey: null });
  const setScrollNode = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    // The grid is built anew each time the viewer gives way to it, so the selected tile is brought into view again.
    if (node) previousViewRef.current = { open: false, selectedKey: null };
    setScrollElement(node);
  }, []);
  const lazyTiles = useLazyGalleryTiles(scrollElement);

  useLayoutEffect(() => {
    const previous = previousViewRef.current;
    const shouldCenterSelected = !previous.open;
    previousViewRef.current = { open: true, selectedKey };
    const selectedEl = selectedKey ? itemRefs.current[selectedKey] : null;
    if (shouldCenterSelected && selectedEl) {
      selectedEl.scrollIntoView({ block: "center" });
      return;
    }
    if (scrollRef.current) scrollRef.current.scrollTop = lastScrollTopRef.current;
  }, [selectedKey, layoutKey, scrollElement]);

  const rememberScroll = () => {
    lastScrollTopRef.current = scrollRef.current?.scrollTop ?? 0;
  };
  return { scrollRef, scrollElement, setScrollNode, itemRefs, lazyTiles, rememberScroll };
}
