import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import { encodeSaveJpeg, encodeSavePng, SAVE_JPEG_QUALITY } from "../modules/render/save";
import { inputFile } from "./renderFiles";

export interface SaveRenderCase {
  id: string;
  /** renderRoot 기준 직렬 RGBA8 bin(.rgba8.bin) 상대 경로다. */
  rgbaPath: string;
  rgbaSha256: string;
  width: number;
  height: number;
  /** 사진첩 JPEG 품질 0..100. 없으면 저장 모듈 기본값(SAVE_JPEG_QUALITY)을 쓴다. */
  jpegQuality?: number;
}

export interface SaveReceipt {
  id: string;
  rgbaSha256: string;
  width: number;
  height: number;
  png: { bytes: number; sha256: string; reencodeEqual: boolean };
  jpeg: { bytes: number; sha256: string; quality: number };
}

function readCaseRgba(sample: SaveRenderCase): Uint8Array {
  const rgba = inputFile(sample.rgbaPath).bytesSync();
  if (rgba.byteLength !== sample.width * sample.height * 4) {
    throw new Error(`RGBA 크기가 화소 수와 다릅니다 (${sample.id})`);
  }
  if (sha256(rgba) !== sample.rgbaSha256) throw new Error(`RGBA 해시 불일치 (${sample.id})`);
  return rgba;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

// 두 요청이 진행 중일 때 원본을 바꿔도 호출 시점의 화소가 저장되는지 작은 표본으로 잰다.
async function verifySnapshot(input: { rgba: Uint8Array; width: number; height: number }, expected: Uint8Array) {
  const copied = { ...input, rgba: input.rgba.slice() };
  const first = encodeSavePng(copied);
  const second = encodeSavePng(copied);
  copied.rgba.fill(0);
  for (const result of await Promise.all([first, second])) {
    if (!result.bytes || !bytesEqual(result.bytes, expected)) throw new Error("동시 저장 입력 보존 실패");
  }
  const invalid = await encodeSavePng({ ...input, width: 0 });
  if (invalid.bytes || !invalid.error) throw new Error("잘못된 저장 너비를 허용했습니다");
  console.log("[save-snapshot] 동시 저장 두 건 일치, 잘못된 너비 거절");
}

export async function drawSaveCase(sample: SaveRenderCase, output: Directory): Promise<SaveReceipt> {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 저장 사례 이름");
  const rgba = readCaseRgba(sample);
  const input = { rgba, width: sample.width, height: sample.height };
  const png = await encodeSavePng(input);
  if (!png.bytes) throw new Error(`${sample.id} PNG ${png.error}`);
  if (sample.id === "save-small-64") await verifySnapshot(input, png.bytes);
  const pngAgain = await encodeSavePng(input);
  const reencodeEqual = pngAgain.bytes !== null && bytesEqual(png.bytes, pngAgain.bytes);
  const quality = sample.jpegQuality ?? SAVE_JPEG_QUALITY;
  const jpeg = encodeSaveJpeg(input, quality);
  if (!jpeg.bytes) throw new Error(`${sample.id} JPEG ${jpeg.error}`);
  new File(output, `${sample.id}.save.png`).writeSync(png.bytes);
  new File(output, `${sample.id}.save.jpg`).writeSync(jpeg.bytes);
  const receipt: SaveReceipt = {
    id: sample.id, rgbaSha256: sample.rgbaSha256, width: sample.width, height: sample.height,
    png: { bytes: png.bytes.length, sha256: sha256(png.bytes), reencodeEqual },
    jpeg: { bytes: jpeg.bytes.length, sha256: sha256(jpeg.bytes), quality },
  };
  new File(output, `${sample.id}.save.json`).writeSync(JSON.stringify(receipt, null, 2) + "\n");
  console.log("[save-render]", JSON.stringify(receipt));
  return receipt;
}
