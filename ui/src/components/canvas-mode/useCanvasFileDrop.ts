import { useCallback, useState, type DragEvent } from "react";
import type { GenerateItem } from "../../types";

const IMAGE_FILE = /^image\/(png|jpeg|webp)$/;

/**
 * Dropping an image file on the canvas screen imports it into the library: the first PNG, JPEG or WebP of the drop. Only a drag that
 * carries files lights the drop hint, so dragging text or a result around the screen does nothing.
 */
export function useCanvasFileDrop(importLocalImageToHistory: (file: File) => Promise<GenerateItem | null>) {
  const [dropActive, setDropActive] = useState(false);

  const onDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    setDropActive((prev) => (prev ? prev : true));
  }, []);

  const onDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropActive(false);
  }, []);

  const onDrop = useCallback(
    async (e: DragEvent<HTMLElement>) => {
      if (!Array.from(e.dataTransfer.types).includes("Files")) return;
      e.preventDefault();
      setDropActive(false);
      const files = Array.from(e.dataTransfer.files).filter((f) => IMAGE_FILE.test(f.type));
      if (files.length === 0) return;
      await importLocalImageToHistory(files[0]);
    },
    [importLocalImageToHistory],
  );

  return { dropActive, onDragOver, onDragLeave, onDrop };
}
