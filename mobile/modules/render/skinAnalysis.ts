import { NitroModules, type HybridObject } from "react-native-nitro-modules";

interface SkinBridge extends HybridObject<{ ios: "c++"; android: "c++" }> {
  analyzeSkin(detection: ArrayBuffer, rgba: ArrayBuffer, width: number, height: number,
    selected: number, all: boolean): Promise<ArrayBuffer>;
}

// JS 하위 배열 앞뒤의 바이트는 네이티브 호출에 포함하지 않는다.
function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  return new Uint8Array(bytes).buffer;
}

export async function analyzeSkin(detection: Uint8Array, rgba: Uint8Array, width: number, height: number,
  selected: number, scope: "face" | "all") {
  const bridge = NitroModules.createHybridObject<SkinBridge>("RetouchBridge");
  const buffer = await bridge.analyzeSkin(exactBuffer(detection), exactBuffer(rgba), width, height, selected, scope === "all");
  const planeLength = width * height * 4;
  const headerBytes = 6 * Float64Array.BYTES_PER_ELEMENT;
  if (buffer.byteLength !== headerBytes + 3 * planeLength) throw new Error("피부 분석 출력 길이가 다릅니다");
  const [red, green, blue, circleRatio, faceWidth, mouth] = new Float64Array(buffer, 0, 6);
  return { width, height, mean: [red, green, blue] as [number, number, number], circleRatio, faceWidth,
    mouthOpen: mouth !== 0, mask: new Uint8Array(buffer, headerBytes, planeLength),
    mask2: new Uint8Array(buffer, headerBytes + planeLength, planeLength),
    mask3: new Uint8Array(buffer, headerBytes + 2 * planeLength, planeLength) };
}
