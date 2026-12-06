import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { BrushPoint, BrushStroke } from "../../../lib/retouch/brushWarp";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import type { RetouchController } from "./useCanvasRetouch";

function point(event: PointerEvent<HTMLCanvasElement>): BrushPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

function appendBrushPoint(recipe: RetouchRecipe, next: BrushPoint, outputScale: number): RetouchRecipe {
  const last = recipe.brush.at(-1);
  const previous = last?.points.at(-1);
  if (!last || !previous) return recipe;
  const distance = Math.hypot(next.x - previous.x, (next.y - previous.y) / last.aspect * outputScale);
  if (distance < last.radius * (last.mode === "push" ? 0.04 : 0.25)) return recipe;
  return { ...recipe, brush: [...recipe.brush.slice(0, -1), { ...last, points: [...last.points, next] }] };
}

function finishBrushStroke(recipe: RetouchRecipe): RetouchRecipe {
  const last = recipe.brush.at(-1);
  return last?.mode === "push" && last.points.length === 1
    ? { ...recipe, brush: recipe.brush.slice(0, -1) } : recipe;
}

/** Each captured pointer paints one immutable stroke into the shared recipe. */
export function useRetouchBrushPointer(retouch: RetouchController) {
  const pointer = useRef<number | null>(null);
  const [cursor, setCursor] = useState<BrushPoint | null>(null);
  const drawing = retouch.open && retouch.tab === "portrait" && retouch.brushOpen && retouch.status === "ready" && !retouch.applying
    && (retouch.brushMode !== "restore" || retouch.recipe.brush.length > 0);
  const { gesture } = retouch;
  useEffect(() => {
    if (!drawing) {
      pointer.current = null;
      setCursor(null);
      gesture.end();
    }
  }, [drawing, gesture]);

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = event.pointerId;
    gesture.begin();
    const start = point(event);
    setCursor(start);
    const { width, height } = event.currentTarget.getBoundingClientRect();
    const stroke: BrushStroke = {
      mode: retouch.brushMode,
      radius: retouch.brushSize / 100,
      strength: retouch.brushStrength / 100,
      aspect: width / height * retouch.outputScale,
      points: [start],
    };
    retouch.setRecipe((current) => ({ ...current, brush: [...current.brush, stroke] }));
  };

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing) return;
    const next = point(event);
    setCursor(next);
    if (pointer.current !== event.pointerId) return;
    retouch.setRecipe((current) => appendBrushPoint(current, next, retouch.outputScale));
  };

  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    retouch.setRecipe(finishBrushStroke);
    gesture.end();
  };

  return { cursor, drawing, onPointerDown, onPointerMove, onPointerUp,
    onPointerLeave: () => { if (pointer.current === null) setCursor(null); } };
}
