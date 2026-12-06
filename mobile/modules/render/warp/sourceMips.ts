/**
 * 수동 밉 레벨. 2.14에는 밉 생성 API가 없다(makeCopyWithDefaultMipmaps는 문서 주석에만
 * 있고 TS 선언·네이티브 래퍼가 없어 호출 불가) — 그래서 0.5배씩 오프스크린에 그려
 * 만든다. 정확히 0.5 축소의 쌍선형은 2×2 박스 평균이라 GL generateMipmap의 레벨
 * 생성과 같다. levels[0]은 입력 이미지 그대로(소유 아님)이고 나머지는 여기서 만든다.
 * 레벨 수는 맵의 실제 최대 축소에서 온다(mipDepth.ts). 원본이 홀수 크기여도 각 단계의
 * 실제 크기(max(1, floor/2))로 만들고, 좌표 스케일은 renderWarp가 그 실제 크기로
 * 계산한다.
 */
import {
  FilterMode,
  MipmapMode,
  Skia,
  type SkImage,
} from "@shopify/react-native-skia";

export function buildMipLevels(source: SkImage, depth: number): SkImage[] | null {
  const levels: SkImage[] = [source];
  for (let i = 0; i < depth - 1; i += 1) {
    const prev = levels[levels.length - 1];
    if (prev.width() <= 1 && prev.height() <= 1) break;
    const w = Math.max(1, Math.floor(prev.width() / 2));
    const h = Math.max(1, Math.floor(prev.height() / 2));
    const surface = Skia.Surface.MakeOffscreen(w, h);
    if (!surface) {
      // 할당 실패는 마지막 레벨 복제로 숨기지 않고 렌더 오류로 전파한다.
      disposeMipLevels(levels, source);
      return null;
    }
    const paint = Skia.Paint();
    surface.getCanvas().drawImageRectOptions(
      prev,
      Skia.XYWHRect(0, 0, prev.width(), prev.height()),
      Skia.XYWHRect(0, 0, w, h),
      FilterMode.Linear,
      MipmapMode.None,
      paint
    );
    const image = surface.makeImageSnapshot();
    paint.dispose();
    surface.dispose();
    levels.push(image);
  }
  return levels;
}

/** levels[0](입력 이미지)는 건드리지 않고 여기서 만든 레벨만 폐기한다. */
export function disposeMipLevels(levels: SkImage[], base: SkImage): void {
  const seen = new Set<SkImage>();
  for (const image of levels) {
    if (image !== base && !seen.has(image)) {
      seen.add(image);
      image.dispose();
    }
  }
}
