/**
 * 피부 렌더가 받는 분석 팩 입력(plan 8.2 V3). 정본 ui/src/lib/retouch/skinPack.ts의
 * SkinPack과 같은 채널 배치다. 평면은 분석 그리드(골든 기준 768×1024) RGBA8 바이트
 * (위 행부터)이고 채널 의미는 다음과 같다.
 *
 * - mask: r 피부, g 눈, b 다크서클, a 치아
 * - mask2: r 이마, g 미간, b 눈가, a 스마일라인
 * - mask3: r 마리오네트, g 입술, b 홍채, a 눈 흰자
 * - fix: rgb 대체색, a 대체 가중치. 슬라이더 조합마다 다른 평면이므로 분석 측
 *   composeSkinPack 상당(rasterFix)이 만들어 넣는다. 이번 7키 범위는 전부 0이고
 *   null이면 영 평면과 같다(combine이 fix.a만 읽는다).
 *
 * S1(Rust) 분석 자리 결정과 이 렌더 모듈은 분리돼 있다. 이 모듈은 평면과 스칼라를
 * 받아 GPU로 합성할 뿐 마스크를 계산하지 않는다.
 */

import { AlphaType, ColorType, Skia, type SkImage } from "@shopify/react-native-skia";
import { splitPlaneBytes } from './skinPlaneBytes';
import type { WarpMap } from "../warp/sourceUv";
import { encodeMapF32Planes } from "../warp/mapEncode";
import { mapValidationError } from "../warp/mapEncode";
import type { SkinTexturePack } from "./skinTexturePack";

export interface SkinPlane {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface SkinPackInput {
  readonly width: number;
  readonly height: number;
  /** 얼굴 폭(이미지 폭에 대한 비율). 블러 시그마와 랜드마크 스케일의 기준이다. */
  readonly faceWidth: number;
  /** 피부 평균색 0..1(referenceTone). */
  readonly mean: readonly [number, number, number];
  readonly circleRatio: number;
  readonly mouthOpen: boolean;
  readonly mask: SkinPlane;
  readonly mask2: SkinPlane;
  readonly mask3: SkinPlane;
  readonly fix: SkinPlane | null;
  readonly texture?: SkinTexturePack | null;
}

export function validateSkinPack(pack: SkinPackInput): string | null {
  if (!Number.isInteger(pack.width) || !Number.isInteger(pack.height) || pack.width < 1 || pack.height < 1) return "팩 크기";
  if (!Number.isFinite(pack.faceWidth) || pack.faceWidth < 0) return "faceWidth";
  if (pack.mean.length !== 3 || pack.mean.some((value) => !Number.isFinite(value))) return "mean";
  if (!Number.isFinite(pack.circleRatio)) return "circleRatio";
  for (const plane of [pack.mask, pack.mask2, pack.mask3, pack.fix]) {
    if (!plane) continue;
    if (plane.width !== pack.width || plane.height !== pack.height) return "평면 크기 불일치";
    if (!(plane.bytes instanceof Uint8Array) || plane.bytes.length !== plane.width * plane.height * 4) return "평면 바이트 길이";
  }
  if (pack.texture) {
    const t = pack.texture;
    if (!Number.isInteger(t.width) || !Number.isInteger(t.height) || t.width < 1 || t.height < 1) return "texture 팩 크기";
    if (!(t.extraMask instanceof Uint8Array) || t.extraMask.length !== t.width * t.height * 4) return "extraMask 길이";
    for (const face of t.faces) {
      if (!(face.mask instanceof Uint8Array) || face.mask.length !== t.width * t.height * 4) return "얼굴 마스크 길이";
      if (!(face.poreMask instanceof Uint8Array) || face.poreMask.length !== t.width * t.height * 4) return "pore 마스크 길이";
    }
  }
  return null;
}

/** Opaque RGBA8 이미지. Data는 이미지가 참조하므로 만든 뒤 바로 폐기한다(colorRenderProbe 규약). */
export function opaquePlaneImage(bytes: Uint8Array, width: number, height: number): SkImage | null {
  const data = Skia.Data.fromBytes(bytes);
  try {
    return Skia.Image.MakeImage(
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque }, data, width * 4,
    );
  } finally {
    data.dispose();
  }
}

/** 분석 평면 한 장을 RGB·알파 불투명 이미지 쌍으로 만든다. */
export function makePlaneImages(plane: SkinPlane): { rgb: SkImage; alpha: SkImage } | null {
  const split = splitPlaneBytes(plane);
  const rgb = opaquePlaneImage(split.rgb, plane.width, plane.height);
  if (!rgb) return null;
  const alpha = opaquePlaneImage(split.alpha, plane.width, plane.height);
  if (!alpha) {
    rgb.dispose();
    return null;
  }
  return { rgb, alpha };
}

/** 워프 맵을 Nearest 텍셀 읽기용 평면 이미지 3장으로 만든다(warp 모듈 인코딩 계약). */
export function makeWarpMapImages(map: WarpMap): { images: SkImage[]; width: number; height: number } | null {
  if (mapValidationError(map)) return null;
  const planes = encodeMapF32Planes(map);
  const images: SkImage[] = [];
  for (const bytes of planes) {
    const image = opaquePlaneImage(bytes, map.width, map.height);
    if (!image) {
      for (const made of images) made.dispose();
      return null;
    }
    images.push(image);
  }
  return { images, width: map.width, height: map.height };
}
