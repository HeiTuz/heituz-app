import { useEffect, useRef, useState, type Dispatch, type PointerEvent, type SetStateAction } from "react";
import type { MaskPoint, MaskStroke } from "../../../lib/retouch/localMask";
import type { LocalAdjustment } from "../../../lib/retouch/localRecipe";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import type { RetouchGestureApi } from "./retouchGesture";

/** The slice of RetouchController the local-adjustment UI reads; the full controller satisfies it. */
export interface RetouchLocalState {
  open: boolean;
  tab: string;
  status: string;
  applying: boolean;
  recipe: RetouchRecipe;
  setRecipe: Dispatch<SetStateAction<RetouchRecipe>>;
  /** One brush stroke, one handle drag: one undo step. */
  gesture: RetouchGestureApi;
  localId: string | null;
  setLocalId: (id: string | null) => void;
  /** Brush diameter, percent of the shorter image side. */
  maskSize: number;
  setMaskSize: (value: number) => void;
  maskHardness: number;
  setMaskHardness: (value: number) => void;
  maskOpacity: number;
  setMaskOpacity: (value: number) => void;
  erase: boolean;
  setErase: (value: boolean) => void;
}

export function selectedLocal(retouch: Pick<RetouchLocalState, "recipe" | "localId">): LocalAdjustment | null {
  return retouch.recipe.locals.find((local) => local.id === retouch.localId) ?? null;
}

/** Immutably replaces one local adjustment by id. */
export function updateLocal(recipe: RetouchRecipe, id: string, change: (local: LocalAdjustment) => LocalAdjustment): RetouchRecipe {
  return { ...recipe, locals: recipe.locals.map((local) => (local.id === id ? change(local) : local)) };
}

function pointAt(event: PointerEvent<HTMLCanvasElement>): MaskPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

function withStroke(recipe: RetouchRecipe, id: string, change: (strokes: MaskStroke[]) => MaskStroke[]): RetouchRecipe {
  return updateLocal(recipe, id, (local) => (local.mask.type === "brush"
    ? { ...local, mask: { ...local.mask, strokes: change(local.mask.strokes) } } : local));
}

/** Each captured pointer paints one immutable stroke into the selected brush mask. */
export function useLocalMaskPointer(retouch: RetouchLocalState) {
  const pointer = useRef<number | null>(null);
  const erasing = useRef(false);
  const box = useRef({ width: 1, height: 1 });
  const [cursor, setCursor] = useState<MaskPoint | null>(null);
  const selected = selectedLocal(retouch);
  const drawing = retouch.open && retouch.tab === "locals" && retouch.status === "ready" && !retouch.applying
    && selected?.mask.type === "brush";
  const id = selected?.id ?? null;
  const { gesture } = retouch;
  useEffect(() => {
    if (!drawing) {
      pointer.current = null;
      setCursor(null);
      gesture.end();
    }
  }, [drawing, gesture]);

  const measure = (event: PointerEvent<HTMLCanvasElement>) => {
    const { width, height } = event.currentTarget.getBoundingClientRect();
    box.current = { width: Math.max(1, width), height: Math.max(1, height) };
  };

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing || id === null || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = event.pointerId;
    gesture.begin();
    erasing.current = retouch.erase || event.altKey;
    measure(event);
    const start = pointAt(event);
    setCursor(start);
    const stroke: MaskStroke = {
      points: [start], size: retouch.maskSize / 100, hardness: retouch.maskHardness / 100, opacity: retouch.maskOpacity / 100,
      ...(erasing.current ? { mode: "erase" as const } : {}),
    };
    retouch.setRecipe((current) => withStroke(current, id, (strokes) => [...strokes, stroke]));
  };

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing || id === null) return;
    erasing.current = retouch.erase || event.altKey;
    measure(event);
    const next = pointAt(event);
    setCursor(next);
    if (pointer.current !== event.pointerId) return;
    const { width, height } = box.current;
    retouch.setRecipe((current) => withStroke(current, id, (strokes) => {
      const last = strokes.at(-1);
      const previous = last?.points.at(-1);
      if (!last || !previous) return strokes;
      // Skip samples closer than a tenth of the stamp so a long drag stays small.
      if (Math.hypot((next.x - previous.x) * width, (next.y - previous.y) * height) / Math.min(width, height) < last.size * 0.1) return strokes;
      return [...strokes.slice(0, -1), { ...last, points: [...last.points, next] }];
    }));
  };

  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    gesture.end();
  };

  const { width, height } = box.current;
  return {
    cursor, drawing, erase: retouch.erase, setErase: retouch.setErase, onPointerDown, onPointerMove, onPointerUp,
    /** Cursor ring radius as a fraction of the image width (the layer draws width = radius * 200%). */
    radius: retouch.maskSize / 100 * Math.min(width, height) / width / 2,
    onPointerLeave: () => { if (pointer.current === null) setCursor(null); },
  };
}
