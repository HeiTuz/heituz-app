/** 드래그 중 미리보기 한 변 상한(px). 손을 떼기 전에는 프레임 시간을 위해 이 크기로 그린다. */
export const dragEdge = 720;

type Size = { width: number; height: number };

/**
 * 손을 뗀 뒤 그릴 미리보기의 긴 변(px). 사진이 화면 칸(px)에 contain으로 앉았을 때의 긴 변이다.
 * 사진보다 크게 그려도 사진 크기에서 멈추고(previewSize), 드래그 크기보다 작게는 내리지 않는다. 칸 크기를 모르면 드래그 크기다.
 */
export function settleEdge(photo: Size, stagePx: Size | null): number {
  if (!stagePx || stagePx.width <= 1 || stagePx.height <= 1) return dragEdge;
  // 칸 px는 pt x 화면 배율의 부동소수 잡음(1021.00003)을 달고 온다. 정수 px로 맞춰야 ceil이 한 칸 크게 그리지 않고, 사진이 칸에 1:1로 앉는다.
  const fit = Math.min(Math.round(stagePx.width) / photo.width, Math.round(stagePx.height) / photo.height);
  return Math.max(dragEdge, Math.round(Math.max(photo.width, photo.height) * Math.min(1, fit)));
}
