/**
 * 맵의 실제 최대 축소로 필요한 밉 레벨 수를 계산한다(순수).
 * 셰이더가 표본하는 필드는 맵의 쌍선형이라, 인접 맵 칸 사이 원본 좌표 차이가
 * 화소당 원본 텍셀 수(축적 ρ)의 상한을 정한다. 셰이더의 distance는 벡터 길이라
 * 성분별 max가 아니라 hypot으로 잰다. 가장자리 반 칸은 확장 의미에서 identity
 * 기울기(max(sourceWidth/outputWidth, sourceHeight/outputHeight))가 그대로
 * 남으므로 함께 포함한다. 트라이리니어가 이웃 레벨을 더 쓰므로 ceil(log2(maxρ))에
 * 1을 더한다. 칸 중심에서 sourceUvAt은 저장된 맵 값과 같음이 검증돼 있으므로
 * data를 직접 읽어 중복 계산을 피한다.
 */
import type { WarpMap } from "./sourceUv";

export function requiredMipDepth(
  map: WarpMap,
  sourceWidth: number,
  sourceHeight: number,
  outputWidth: number,
  outputHeight: number
): number {
  let maxRho = Math.max(
    sourceWidth / outputWidth,
    sourceHeight / outputHeight
  );
  for (let my = 0; my < map.height; my += 1) {
    for (let mx = 0; mx < map.width; mx += 1) {
      const i = (my * map.width + mx) * 2;
      if (mx + 1 < map.width) {
        const dx = (map.data[i + 2] - map.data[i]) * sourceWidth;
        const dy = (map.data[i + 3] - map.data[i + 1]) * sourceHeight;
        maxRho = Math.max(maxRho, Math.hypot(dx, dy) / (outputWidth / map.width));
      }
      if (my + 1 < map.height) {
        const j = ((my + 1) * map.width + mx) * 2;
        const dx = (map.data[j] - map.data[i]) * sourceWidth;
        const dy = (map.data[j + 1] - map.data[i + 1]) * sourceHeight;
        maxRho = Math.max(maxRho, Math.hypot(dx, dy) / (outputHeight / map.height));
      }
    }
  }
  const pyramidMax = 1 + Math.floor(Math.log2(Math.max(sourceWidth, sourceHeight)));
  return Math.min(Math.max(1, Math.ceil(Math.log2(maxRho)) + 1), pyramidMax);
}
