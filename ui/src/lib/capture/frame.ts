/** 직립 미리보기의 정수 픽셀 경계. right와 bottom은 영역 밖의 첫 경계다. */
export interface PixelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FrameMetrics {
  meanLuma: number;
  laplacianVariance: number;
}

export type PixelReason = "invalid-frame" | "too-dark" | "too-bright" | "blurred";

// C1 합성 표본용 제안값. 밝기는 full-range Y/255, 분산은 8비트 Y 단위다.
export const PROPOSED_FRAME_LIMITS = { minLuma: 40 / 255, maxLuma: 220 / 255, minVariance: 100 } as const;

export function pixelReasons(metrics: FrameMetrics): PixelReason[] {
  const { meanLuma, laplacianVariance } = metrics;
  if (!Number.isFinite(meanLuma) || meanLuma < 0 || meanLuma > 1 ||
      !Number.isFinite(laplacianVariance) || laplacianVariance < 0) return ["invalid-frame"];
  const reasons: PixelReason[] = [];
  if (meanLuma < PROPOSED_FRAME_LIMITS.minLuma) reasons.push("too-dark");
  if (meanLuma > PROPOSED_FRAME_LIMITS.maxLuma) reasons.push("too-bright");
  if (laplacianVariance < PROPOSED_FRAME_LIMITS.minVariance) reasons.push("blurred");
  return reasons;
}

/** 버퍼를 시계 방향으로 회전하고 선택적으로 좌우 반전한, 크롭·확대 전 영상에 대한 역변환이다. */
export function bufferBox(box: PixelBox, width: number, height: number,
  rotation: 0 | 90 | 180 | 270, mirrored: boolean): PixelBox | null {
  const swap = rotation === 90 || rotation === 270;
  const uprightWidth = swap ? height : width, uprightHeight = swap ? width : height;
  const { left, right, top, bottom } = box;
  if (![width, height, left, right, top, bottom].every(Number.isSafeInteger) ||
      left < 0 || right > uprightWidth || top < 0 || bottom > uprightHeight ||
      right - left < 3 || bottom - top < 3) return null;
  const x0 = mirrored ? uprightWidth - right : left;
  const x1 = mirrored ? uprightWidth - left : right;
  switch (rotation) {
    case 0: return { left: x0, right: x1, top, bottom };
    case 90: return { left: top, right: bottom, top: height - x1, bottom: height - x0 };
    case 180: return { left: width - x1, right: width - x0, top: height - bottom, bottom: height - top };
    case 270: return { left: width - bottom, right: width - top, top: x0, bottom: x1 };
    default: return null;
  }
}
