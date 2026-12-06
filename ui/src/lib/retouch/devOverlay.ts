import { IS_DEV_UI } from "../devMode";
import type { DetectionResult } from "./detectTypes";
import { drawDetectionOverlay, type OverlayOptions } from "./overlayDraw";

/** The overlay is a developer aid, so it exists only where IS_DEV_UI is true (dev server or VITE_IMGGEN2_DEV=1 builds). */
export const RETOUCH_OVERLAY_ENABLED = IS_DEV_UI;

/**
 * Lays a canvas over `host` and paints the detection on it. Returns the canvas, or null in product builds.
 * `host` must be positioned (not `position: static`); the canvas follows its size and ignores pointer events.
 */
export function mountDetectionOverlay(host: HTMLElement, result: DetectionResult, options?: OverlayOptions): HTMLCanvasElement | null {
  if (!RETOUCH_OVERLAY_ENABLED) return null;
  const rect = host.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width));
  canvas.height = Math.max(1, Math.round(rect.height));
  canvas.dataset.retouchOverlay = "detection";
  Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "50" });
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  drawDetectionOverlay(ctx, result, canvas.width, canvas.height, options);
  host.appendChild(canvas);
  return canvas;
}
