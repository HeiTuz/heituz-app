import { useCallback, useEffect, useRef, useState } from "react";

/** Tiles near the viewport render their image; the rest stay empty boxes of the same size. */
export function useLazyGalleryTiles(root: HTMLDivElement | null) {
  const observerRef = useRef<IntersectionObserver | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entered = entries.filter((entry) => entry.isIntersecting);
      if (entered.length === 0) return;
      setVisibleKeys((current) => {
        const next = new Set(current);
        for (const entry of entered) {
          const key = (entry.target as HTMLElement).dataset.galleryLazyKey;
          if (key) next.add(key);
        }
        return next;
      });
    }, { root, rootMargin: "200% 0px" });
    observerRef.current = observer;
    for (const node of nodesRef.current.values()) observer.observe(node);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [root]);

  const register = useCallback((key: string, node: HTMLElement | null) => {
    const previous = nodesRef.current.get(key);
    if (previous && previous !== node) observerRef.current?.unobserve(previous);
    if (node) {
      nodesRef.current.set(key, node);
      observerRef.current?.observe(node);
    } else {
      nodesRef.current.delete(key);
    }
  }, []);

  return { visibleKeys, register, supported: typeof IntersectionObserver !== "undefined" };
}
