/**
 * W 맵의 f32 비트 수송 인코딩(순수, 양자화 없음). 원본 두 f32 성분의 8바이트를
 * 그대로 세 장의 불투명 RGBA_8888 평면에 싼다. 평면 k는 성분 바이트열(리틀
 * 엔디언)의 [3k, 3k+2]를 담고 알파는 255다. 평면0: x0 x1 x2, 평면1: x3 y0 y1,
 * 평면2: y2 y3. 복원은 sksl.ts의 f32FromBytes가 한다.
 */
import type { WarpMap } from "./sourceUv";

export function encodeMapF32Planes(map: WarpMap): Uint8Array[] {
  const cells = map.width * map.height;
  const srcBytes = new Uint8Array(
    map.data.buffer,
    map.data.byteOffset,
    map.data.byteLength
  );
  const planes = [new Uint8Array(cells * 4), new Uint8Array(cells * 4), new Uint8Array(cells * 4)];
  for (let i = 0; i < cells; i += 1) {
    const d = i * 4;
    const s = i * 8;
    planes[0][d] = srcBytes[s];
    planes[0][d + 1] = srcBytes[s + 1];
    planes[0][d + 2] = srcBytes[s + 2];
    planes[0][d + 3] = 255;
    planes[1][d] = srcBytes[s + 3];
    planes[1][d + 1] = srcBytes[s + 4];
    planes[1][d + 2] = srcBytes[s + 5];
    planes[1][d + 3] = 255;
    planes[2][d] = srcBytes[s + 6];
    planes[2][d + 1] = srcBytes[s + 7];
    planes[2][d + 2] = 255;
    planes[2][d + 3] = 255;
  }
  return planes;
}

/** htr_compose_warp 계약에 맞는 맵인지 검사한다. 문제가 있으면 이유를 돌려준다. */
export function mapValidationError(map: WarpMap): string | null {
  if (!Number.isInteger(map.width) || !Number.isInteger(map.height) || map.width <= 0 || map.height <= 0) {
    return "크기";
  }
  if (!(map.data instanceof Float32Array)) return "data가 Float32Array가 아니다";
  if (map.data.length !== map.width * map.height * 2) {
    return "길이 " + map.data.length + " (기대 " + map.width * map.height * 2 + ")";
  }
  if (!Number.isFinite(map.heightScale)) return "heightScale";
  for (let i = 0; i < map.data.length; i += 1) {
    if (!Number.isFinite(map.data[i])) {
      const kind = Number.isNaN(map.data[i]) ? "NaN" : "Infinity";
      return kind + " @ " + i;
    }
  }
  return null;
}
