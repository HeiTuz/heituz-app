import { useEffect, useMemo, useRef, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { createTileGesture } from "./tileGesture";

const PHONE = "(max-width: 800px)";

/** The handlers a thumbnail spreads onto its element so that it opens the way the grid promises (see tileGesture.ts). */
export interface TileGestureProps {
  readonly onPointerDown: (event: PointerEvent) => void;
  readonly onPointerMove: (event: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onClick: (event: MouseEvent) => void;
  readonly onDoubleClick: () => void;
  /** Enter opens the viewer. Space is left to the element's own click, which selects. */
  readonly onKeyDown: (event: KeyboardEvent) => void;
  /** A long press must not raise the browser's image menu. */
  readonly onContextMenu: (event: MouseEvent) => void;
  /** A long press must not start dragging the picture either; only a finger is held back, the mouse still drags. */
  readonly onDragStart: (event: DragEvent) => void;
}

/** Select on click, open on double click, Enter, or (touch) one tap; a touch long press selects. */
export function useTileGesture(onSelect: () => void, onOpen: () => void): TileGestureProps {
  const latest = useRef({ onSelect, onOpen });
  latest.current = { onSelect, onOpen };
  const gesture = useMemo(() => createTileGesture({
    onSelect: () => latest.current.onSelect(),
    onOpen: () => latest.current.onOpen(),
    openOnClick: () => window.matchMedia?.(PHONE).matches === true,
  }), []);
  useEffect(() => gesture.dispose, [gesture]);
  return useMemo<TileGestureProps>(() => ({
    onPointerDown: (event) => gesture.pointerDown(event),
    onPointerMove: (event) => gesture.pointerMove(event),
    onPointerUp: () => gesture.pointerUp(),
    onPointerCancel: () => gesture.pointerCancel(),
    onClick: (event) => gesture.click(event.detail === 0),
    onDoubleClick: () => gesture.doubleClick(),
    onKeyDown: (event) => { if (gesture.key(event.key)) event.preventDefault(); },
    onContextMenu: (event) => { if (gesture.touching()) event.preventDefault(); },
    onDragStart: (event) => { if (gesture.touching()) event.preventDefault(); },
  }), [gesture]);
}
