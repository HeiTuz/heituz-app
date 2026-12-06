import { SEGMENT_CLASSES, type DetectionResult, type Landmark } from "./detectTypes";

/** The slice of CanvasRenderingContext2D the overlay needs, so the drawing can be tested without a browser. */
export interface OverlayContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  fill(): void;
}

export interface OverlayOptions {
  /** Dot radius in canvas pixels. */
  radius?: number;
  /** Tints the person (everything but the background class) with this CSS color; 0 disables. */
  maskAlpha?: number;
}

const FACE_COLOR = "#2dd4bf";
const POSE_COLOR = "#f97316";
const MASK_COLOR = "#a855f7";

function dots(ctx: OverlayContext, points: Landmark[], width: number, height: number, color: string, radius: number): void {
  ctx.fillStyle = color;
  for (const point of points) {
    ctx.beginPath();
    ctx.arc(point.x * width, point.y * height, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Person tint at 256x256 cell resolution, drawn as rectangles scaled to the canvas. Cells under 0.5 person confidence stay clear. */
function drawPersonMask(ctx: OverlayContext, result: DetectionResult, width: number, height: number, alpha: number): void {
  const masks = result.segmentation;
  if (!masks || alpha <= 0) return;
  const background = masks.classes[SEGMENT_CLASSES.indexOf("background")];
  const cellW = width / masks.width;
  const cellH = height / masks.height;
  ctx.fillStyle = MASK_COLOR;
  ctx.globalAlpha = alpha;
  for (let y = 0; y < masks.height; y++) {
    for (let x = 0; x < masks.width; x++) {
      if (1 - background[y * masks.width + x] >= 0.5) ctx.fillRect(x * cellW, y * cellH, cellW + 0.5, cellH + 0.5);
    }
  }
  ctx.globalAlpha = 1;
}

/** Draws face landmarks, pose landmarks and the person mask onto a canvas the size of the displayed image. */
export function drawDetectionOverlay(ctx: OverlayContext, result: DetectionResult, width: number, height: number, options: OverlayOptions = {}): void {
  const radius = options.radius ?? 1.5;
  drawPersonMask(ctx, result, width, height, options.maskAlpha ?? 0.25);
  for (const face of result.faces ?? []) dots(ctx, face, width, height, FACE_COLOR, radius);
  for (const pose of result.poses ?? []) dots(ctx, pose, width, height, POSE_COLOR, radius * 2);
}
