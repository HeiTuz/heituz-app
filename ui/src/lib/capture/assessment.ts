import { bufferBox, pixelReasons, type FrameMetrics, type PixelBox, type PixelReason } from "./frame.ts";
import { evaluateCaptureGeometry, type CaptureCut, type CaptureFrame, type GeometryReason } from "./geometry.ts";
import type { StickerVec3 } from "../retouch/skinStickerGeometry";

type Rotation = Parameters<typeof bufferBox>[3];

export interface CaptureSource {
  /** 회전 전 센서 버퍼의 픽셀 크기. */
  width: number;
  height: number;
  rotation: Rotation;
  mirrored: boolean;
  measure(roi: PixelBox): FrameMetrics | null;
}

function faceRoi(frame: CaptureFrame, source: CaptureSource): PixelBox | null {
  const swap = source.rotation === 90 || source.rotation === 270;
  if (frame.width !== (swap ? source.height : source.width) ||
      frame.height !== (swap ? source.width : source.height) || frame.mirrored !== source.mirrored) return null;

  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const point of frame.faces[0]) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    const x = point.x * frame.width, y = point.y * frame.height;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return bufferBox({ left: Math.floor(left), top: Math.floor(top), right: Math.ceil(right), bottom: Math.ceil(bottom) },
    source.width, source.height, source.rotation, source.mirrored);
}

export function assessCapture(frame: CaptureFrame, cut: CaptureCut, canonical: readonly StickerVec3[],
  source: CaptureSource, previous?: CaptureFrame) {
  const geometry = evaluateCaptureGeometry(frame, cut, canonical, previous);
  const reasons: (GeometryReason | PixelReason)[] = [...geometry.reasons];
  let roi: PixelBox | null = null;
  let pixels: FrameMetrics | null = null;
  if (frame.faces.length === 1) {
    roi = faceRoi(frame, source);
    if (roi) {
      try {
        pixels = source.measure(roi);
      } catch {
        // 네이티브 측정 실패도 해당 프레임의 촬영을 막는다.
      }
    }
    reasons.push(...(pixels ? pixelReasons(pixels) : ["invalid-frame"] as const));
  }
  return { ok: reasons.length === 0, reasons, geometry: geometry.metrics, roi, pixels };
}
