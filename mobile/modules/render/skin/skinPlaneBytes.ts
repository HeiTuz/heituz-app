/**
 * 분석 평면의 바이트 분리(순수). Skia는 셰이더 표본에서 Unpremul 이미지를
 * 프리멀티플라이로 바꿔 알파 0인 화소의 RGB를 지울 수 있으므로, 네 번째 채널
 * (치아·스마일라인·흰자·fix 가중치)을 같은 값의 회색 평면으로 떼어 낸다. 두 장
 * 모두 Opaque(a=255)로 올리면 표본 값이 바이트 그대로다.
 */
import type { SkinPlane } from './skinPack';

export function splitPlaneBytes(plane: SkinPlane): { rgb: Uint8Array; alpha: Uint8Array } {
  const count = plane.width * plane.height;
  const rgb = new Uint8Array(count * 4);
  const alpha = new Uint8Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    rgb[o] = plane.bytes[o];
    rgb[o + 1] = plane.bytes[o + 1];
    rgb[o + 2] = plane.bytes[o + 2];
    rgb[o + 3] = 255;
    const a = plane.bytes[o + 3];
    alpha[o] = a;
    alpha[o + 1] = a;
    alpha[o + 2] = a;
    alpha[o + 3] = 255;
  }
  return { rgb, alpha };
}
