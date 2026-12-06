import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import { AlphaType, ColorType, ImageFormat, Skia } from "@shopify/react-native-skia";

/** 직렬 저장 입력: RGBA_8888 Unpremul 행우선, 바이트 수는 width×height×4여야 한다. */
export interface SaveInput {
  rgba: Uint8Array;
  width: number;
  height: number;
}

export interface SaveBytesResult {
  bytes: Uint8Array | null;
  error: string | null;
}

/** 사진첩 JPEG 품질 0..100. [제안] 계획에 값이 없어 M 단위 사용자 결정 대기다. */
export const SAVE_JPEG_QUALITY = 90;

function validSaveInput({ rgba, width, height }: SaveInput): boolean {
  const sizeValid = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0;
  return sizeValid && rgba.byteLength === width * height * 4;
}

function encodeWithSkia(input: SaveInput, format: ImageFormat, quality?: number): SaveBytesResult {
  if (!validSaveInput(input)) return { bytes: null, error: "save_image_input_invalid" };
  const { rgba, width, height } = input;
  // renderFiles.writePixels와 같은 수명 계약: Data는 이미지를 다 쓸 때까지 살아 있어야 한다.
  const data = Skia.Data.fromBytes(rgba);
  try {
    const info = { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul };
    const image = Skia.Image.MakeImage(info, data, width * 4);
    if (!image) return { bytes: null, error: "save_image_failed" };
    try {
      const bytes = quality === undefined ? image.encodeToBytes(format) : image.encodeToBytes(format, quality);
      if (!bytes || bytes.length === 0) return { bytes: null, error: "save_encode_failed" };
      return { bytes, error: null };
    } finally {
      image.dispose();
    }
  } finally {
    data.dispose();
  }
}

export function encodeSaveJpeg(input: SaveInput, quality = SAVE_JPEG_QUALITY): SaveBytesResult {
  if (!validSaveInput(input)) return { bytes: null, error: "save_image_input_invalid" };
  if (!Number.isInteger(quality) || quality < 0 || quality > 100) {
    return { bytes: null, error: "save_quality_invalid" };
  }
  return encodeWithSkia(input, ImageFormat.JPEG, quality);
}

interface SaveBridge extends HybridObject<{ ios: "c++"; android: "c++" }> {
  encodePng(rgba: ArrayBuffer, width: number, height: number): Promise<ArrayBuffer>;
}

function hasRetouchBridge(): boolean {
  try {
    return NitroModules.hasHybridObject("RetouchBridge");
  } catch {
    return false;
  }
}

export async function encodeSavePng(input: SaveInput): Promise<SaveBytesResult> {
  if (!hasRetouchBridge()) return encodeWithSkia(input, ImageFormat.PNG);
  const { rgba, width, height } = input;
  const buffer = rgba.buffer instanceof ArrayBuffer && rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength
    ? rgba.buffer : new Uint8Array(rgba).buffer;
  try {
    const bridge = NitroModules.createHybridObject<SaveBridge>("RetouchBridge");
    const result = await bridge.encodePng(buffer, width, height);
    return { bytes: new Uint8Array(result), error: null };
  } catch (error) {
    return { bytes: null, error: String(error) };
  }
}
