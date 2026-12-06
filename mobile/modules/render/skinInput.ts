import type { SkImage } from "@shopify/react-native-skia";
import { comboSmallRenderSize } from "./color/autoInput";
import { renderWarpWithSksl } from "./warp/renderWarp";
import { analyzeSkin } from "./skinAnalysis";
import type { SkinPackInput } from "./skin/skinPack";

// STAGE_RAW의 입력은 변형 전 사진이다. 셀 하나의 중심을 그대로 돌려주면
// 좌표는 전체 화면에서 항등이고, 원본 축소 표본화는 V2와 같은 경로를 사용한다.
const identity = { width: 1, height: 1, heightScale: 1, data: Float32Array.of(0.5, 0.5) };

export function skinAnalysisInput(source: SkImage) {
  const { width, height } = comboSmallRenderSize(source.width(), source.height());
  const result = renderWarpWithSksl({ map: identity, source, outputWidth: width, outputHeight: height });
  if (!result.pixels) throw new Error(result.error ?? "피부 분석용 원본을 줄이지 못했습니다");
  return { rgba: result.pixels, width, height };
}

export async function prepareSkinPack(source: SkImage, detection: Uint8Array, selected: number,
  scope: "face" | "all"): Promise<SkinPackInput> {
  const { rgba, width, height } = skinAnalysisInput(source);
  const base = await analyzeSkin(detection, rgba, width, height, selected, scope);
  const plane = (bytes: Uint8Array) => ({ width, height, bytes });
  return { width, height, faceWidth: base.faceWidth, mean: base.mean, mouthOpen: base.mouthOpen,
    circleRatio: base.circleRatio, mask: plane(base.mask), mask2: plane(base.mask2),
    mask3: plane(base.mask3), fix: null };
}
