import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { BrushPoint } from "../../../lib/retouch/brushWarp";
import type { SkinSpot } from "../../../lib/retouch/skinRecipe";
import { SPOT_SIZE_STEP } from "./useRetouchSkinTool";
import type { RetouchController } from "./useCanvasRetouch";

function point(event: PointerEvent<HTMLCanvasElement>): BrushPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

/** Spots are stamped along the stroke; the spacing keeps neighbours overlapping so a drag leaves no gaps. */
function appendSpot(strokes: SkinSpot[][], next: SkinSpot, aspect: number): SkinSpot[][] {
  const last = strokes.at(-1);
  const previous = last?.at(-1);
  if (!last || !previous) return strokes;
  if (Math.hypot(next.x - previous.x, (next.y - previous.y) * aspect) < next.r * 1.2) return strokes;
  return [...strokes.slice(0, -1), [...last, next]];
}

/** The blemish brush: each captured pointer adds one stroke of stamped fill spots to the skin recipe. */
export function useRetouchSpotPointer(retouch: RetouchController) {
  const pointer = useRef<number | null>(null);
  const [cursor, setCursor] = useState<BrushPoint | null>(null);
  const drawing = retouch.open && retouch.tab === "portrait" && retouch.spotOn && retouch.status === "ready" && !retouch.applying;
  const radius = retouch.spotSize * SPOT_SIZE_STEP / 100;
  const { gesture } = retouch;
  useEffect(() => {
    if (!drawing) {
      pointer.current = null;
      setCursor(null);
      gesture.end();
    }
  }, [drawing, gesture]);

  const spotAt = (event: PointerEvent<HTMLCanvasElement>): { spot: SkinSpot; aspect: number } => {
    const at = point(event);
    const { width, height } = event.currentTarget.getBoundingClientRect();
    return { spot: { x: at.x, y: at.y, r: radius }, aspect: height / width };
  };
  const update = (fn: (strokes: SkinSpot[][]) => SkinSpot[][]) => retouch.setRecipe((current) => ({
    ...current, skin: { ...current.skin, spots: fn(current.skin.spots) },
  }));

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = event.pointerId;
    gesture.begin();
    const { spot } = spotAt(event);
    setCursor({ x: spot.x, y: spot.y });
    update((strokes) => [...strokes, [spot]]);
  };
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing) return;
    const { spot, aspect } = spotAt(event);
    setCursor({ x: spot.x, y: spot.y });
    if (pointer.current === event.pointerId) update((strokes) => appendSpot(strokes, spot, aspect));
  };
  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    gesture.end();
  };
  return { cursor, drawing, radius, onPointerDown, onPointerMove, onPointerUp,
    onPointerLeave: () => { if (pointer.current === null) setCursor(null); } };
}
