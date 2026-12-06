// V4 저장 인코딩 골든의 사례 정의(plan 8.2 V4, 정본 6.9 저장 파일 행).
// 웹 packer(packSaveV4.mjs)와 시뮬레이터 probe(saveRenderProbe.ts)가 같은 .rgba8.bin
// 바이트를 쓰는 동일 RGBA 계약의 입력 목록이다. 저장 계약은 RGBA 바이트부터 고정하고
// 사진 디코딩 차이가 섞이지 않게 한다. 합성 사례는 고정 시드 xorshift로 만들어 깨끗한
// 체크아웃에서 재현되고, 사진 사례는 저장소 안 추적 원본(juri-frontal, 1536×2048,
// render-manifest.json photos.sourceSha256)을 sharp로 RGBA8로 디코딩한다.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import sharp from "sharp";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PHOTO = {
  id: "save-photo-juri-frontal",
  source: "references/retouch-reference/originals/juri-frontal.png",
  sourceSha256: "8d8d43afba215d44a0aab18b7f4f7022909d24f5b1e37d809f6de0a36588b782",
};

/** 고정 시드 xorshift32. */
function xorshift(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
    return state;
  };
}

/** 합성 RGBA: 채널 그라디언트 + 노이즈 + 알파 다양성(불투명·반투명·투명 행). */
export function buildSyntheticSaveRgba(width, height, seed) {
  const next = xorshift(seed);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      rgba[at] = Math.trunc((x * 255) / Math.max(1, width - 1));
      rgba[at + 1] = Math.trunc((y * 255) / Math.max(1, height - 1));
      rgba[at + 2] = next() & 0xff;
      rgba[at + 3] = y % 4 === 0 ? (x % 3 === 0 ? 0 : 128) : 255;
    }
  }
  return rgba;
}

const SYNTHETIC_SAVE_CASES_V4 = [
  { id: "save-small-64", width: 64, height: 64, seed: 0x12345678 },
  { id: "save-mid-256x384", width: 256, height: 384, seed: 0x87654321 },
  { id: "save-render-384x512", width: 384, height: 512, seed: 0x0f0f0f0f },
];

/** 동기 합성 사례(packer와 stager가 공유). */
export function syntheticSaveCase(definition) {
  return { id: definition.id, width: definition.width, height: definition.height,
    rgba: buildSyntheticSaveRgba(definition.width, definition.height, definition.seed) };
}

/** 사진 사례: 저장소 안 원본을 RGBA8로 디코딩하고 원본 해시로 고정한다. */
export async function photoSaveCase() {
  const bytes = readFileSync(join(ROOT, PHOTO.source));
  if (createHash("sha256").update(bytes).digest("hex") !== PHOTO.sourceSha256) {
    throw new Error(`사진 원본 해시 불일치 (${PHOTO.source})`);
  }
  const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { id: PHOTO.id, source: PHOTO.source, width: decoded.info.width, height: decoded.info.height,
    rgba: new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length) };
}

/** V4 사례 전체: 합성 3종 + 사진 1종. */
export async function allSaveCasesV4() {
  return [...SYNTHETIC_SAVE_CASES_V4.map(syntheticSaveCase), await photoSaveCase()];
}
