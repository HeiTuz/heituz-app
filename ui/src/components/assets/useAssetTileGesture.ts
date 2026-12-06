import type { KeyboardEvent } from "react";
import { useRestoreFocus } from "../library/useRestoreFocus";
import { useTileGesture, type TileGestureProps } from "../library/useTileGesture";

interface AssetTileGestureOptions {
  readonly id: string;
  readonly onSelect?: (id: string) => void;
  readonly onOpen?: (id: string) => void;
  /** The viewer just gave way to the grid: take the keyboard focus back, then say so. */
  readonly restoreFocus: boolean;
  readonly onFocusRestored?: () => void;
}

/**
 * What an asset tile (an article holding the picture button, the star, the toggle and the delete button) needs to open the way
 * the grid promises: click selects, double click, a tap on a phone, or Enter opens. Enter on the tile or its picture opens; keys
 * from the star, the toggle and the delete button stay theirs. Space clicks the tile (selects) as it does a button.
 */
export function useAssetTileGesture({ id, onSelect, onOpen, restoreFocus, onFocusRestored }: AssetTileGestureOptions) {
  const gesture = useTileGesture(() => onSelect?.(id), () => onOpen?.(id));
  const ref = useRestoreFocus<HTMLElement>(restoreFocus, onFocusRestored);
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target === event.currentTarget || target.closest(".assets-tile__preview")) gesture.onKeyDown(event);
    if (event.key === " " && target === event.currentTarget) { event.preventDefault(); onSelect?.(id); }
  };
  const props: TileGestureProps = { ...gesture, onKeyDown };
  return { ref, props };
}
