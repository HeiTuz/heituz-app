import { useEffect, useMemo, useRef } from "react";
import { WarpCache } from "../../../lib/retouch/warpCache";
import { composeRecipeWarp } from "../../../lib/retouch/warpMap";
import { warpedLandmarks } from "../../../lib/retouch/landmarkWarp";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import { drawDetectionOverlay } from "../../../lib/retouch/overlayDraw";
import type { DetectionResult } from "../../../lib/retouch/detectTypes";

/** Landmark dots over the preview; it follows the preview size and never takes pointer events. */
export function RetouchLandmarkOverlay({ result, recipe }: { result: DetectionResult; recipe: RetouchRecipe | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // The renderer remembers its map by the warp-relevant part of the recipe; the overlay does the same, so a colour or skin edit does not rebuild it.
  const warps = useMemo(() => new WarpCache(composeRecipeWarp), []);
  const display = useMemo(() => warpedLandmarks(result, recipe ? warps.resolve(recipe, result) : null), [result, recipe, warps]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const draw = () => {
      canvas.width = Math.max(1, canvas.offsetWidth);
      canvas.height = Math.max(1, canvas.offsetHeight);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawDetectionOverlay(ctx, display, canvas.width, canvas.height, { maskAlpha: 0 });
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [display]);
  return <canvas ref={ref} className="canvas-retouch-overlay" aria-hidden="true" />;
}
