/**
 * texture 얼굴 팩의 skin 평면이 읽는 랜드마크 링. 정본
 * ui/src/lib/retouch/face/topology.ts의 MEDIAPIPE_478에서
 * buildSkinMasks의 skin 평면 경로(얼굴 타원, 눈·눈썹·입술 보호, 얼굴 폭)가
 * 쓰는 필드만 옮겼다. 인덱스 배열은 정본 값 그대로다.
 */

export interface SkinTextureTopologyTable {
  readonly pointCount: number;
  readonly widthEnds: readonly [number, number];
  readonly faceOval: readonly number[];
  readonly eyeRing: readonly [readonly number[], readonly number[]];
  readonly browRing: readonly [readonly number[], readonly number[]];
  readonly lipsOuter: readonly number[];
  readonly nostrils: readonly number[];
}

export const SKIN_TEXTURE_TOPOLOGY_478: SkinTextureTopologyTable = {
  pointCount: 478,
  widthEnds: [234, 454],
  faceOval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
  eyeRing: [
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
  ],
  browRing: [
    [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
    [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
  ],
  lipsOuter: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  nostrils: [98, 327, 2],
};

export function skinTextureTopologyForPoints(_points?: readonly unknown[]): SkinTextureTopologyTable {
  return SKIN_TEXTURE_TOPOLOGY_478;
}
