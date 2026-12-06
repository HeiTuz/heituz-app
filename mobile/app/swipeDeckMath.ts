/** 스와이프 거리가 카드 폭의 26%를 넘거나 속도가 0.42를 넘으면 카드를 넘긴다. */
export function shouldCommitSwipe(dx: number, vx: number, width: number): -1 | 0 | 1 {
  const safeWidth = Math.max(1, width);
  if (dx <= -safeWidth * 0.26 || vx <= -0.42) return 1;
  if (dx >= safeWidth * 0.26 || vx >= 0.42) return -1;
  return 0;
}

/** 끝단에서 부드럽게 감속하는 러버밴드 오프셋. */
export function rubberBandOffset(dx: number, limit = 36): number {
  if (dx === 0 || limit <= 0) return 0;
  const sign = dx < 0 ? -1 : 1;
  const abs = Math.abs(dx);
  return sign * ((abs * limit) / (abs + limit));
}

/** 0..1 비율을 가장 가까운 단계 인덱스(0..count-1)로 스냅한다. */
export function snapIndexFromRatio(ratio: number, count: number): number {
  if (count <= 1) return 0;
  const clamped = Math.min(1, Math.max(0, ratio));
  return Math.round(clamped * (count - 1));
}

/** 전후 비교 분할선 비율을 0.06..0.94 범위로 제한한다. */
export function clampSplitRatio(ratio: number): number {
  return Math.min(0.94, Math.max(0.06, ratio));
}
