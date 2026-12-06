/**
 * texture 단계의 검출 입력. 제품 검출 모듈(D1)이 만든 `.detect.bin` 바이트에서
 * 정본 ui/src/lib/retouch/skinTexturePack.ts의 buildSkinTexturePack이 쓰는
 * 검출과 얼굴별 face-skin 평면을 같은 격자·선택·크롭 경로로 만들고,
 * mobile/modules/render/skin/skinTexturePack.ts의 buildSkinTextureStagePack을
 * 통과시킨다. 얼굴별 평면은 정본 buildSkinMasks(detection, faceIndex, "face",
 * grid.width, grid.height, { neck: false, outline: "legacy" }).skin과 같은 값이고,
 * skinTextureMask.ts의 포트가 계산한다(기준에서 구운 마스크를 읽지 않는다).
 */

import {
  buildSkinTextureStagePack, type FaceSkinPlane, type SkinTextureDetection, type SkinTexturePack, type SkinTextureScope,
} from "./skin/skinTexturePack";
import { textureFaceSkinPlane, type TextureMaskDetection, type TextureMaskPlanes } from "./skinTextureMask";

const HEADER_BYTES = 48;
const KIND_FACE = 1;
const KIND_SEGMENTATION = 4;
const FACE_POINTS = 478;
const POSE_POINTS = 33;
const CLASS_COUNT = 6;
/** 정본 skinTexturePack.ts와 같은 격자 규칙. */
const MAX_EDGE = 512;

export interface SkinTextureStageInput {
  readonly detection: SkinTextureDetection;
  readonly faceSkinPlanes: readonly FaceSkinPlane[];
}

function gridSize(width: number, height: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const nextWidth = Math.max(1, Math.round(width * scale));
  const nextHeight = Math.max(1, Math.round(height * scale));
  return Number.isSafeInteger(nextWidth) && Number.isSafeInteger(nextHeight) ? { width: nextWidth, height: nextHeight } : null;
}

interface DetectBin {
  readonly original: { readonly width: number; readonly height: number };
  readonly faces: readonly (readonly { readonly x: number; readonly y: number }[] | null)[];
  readonly segmentation: TextureMaskPlanes | null;
  readonly faceSegmentations: {
    readonly faceIndex: number;
    readonly crop: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
    readonly masks: TextureMaskPlanes;
  }[];
}

/** 클래스 평면 6장을 little endian f32로 읽는다. */
function readMasks(view: DataView, width: number, height: number, at: number): { planes: TextureMaskPlanes; end: number } {
  const cells = width * height;
  if (width === 0 || height === 0 || width > 4096 || height > 4096 ||
      cells * CLASS_COUNT * 4 > view.byteLength - at) {
    throw new Error("검출 파일의 피부 분할 크기가 올바르지 않습니다");
  }
  const classes: Float32Array[] = [];
  for (let c = 0; c < CLASS_COUNT; c += 1) {
    const plane = new Float32Array(cells);
    for (let i = 0; i < cells; i += 1) plane[i] = view.getFloat32(at + (c * cells + i) * 4, true);
    classes.push(plane);
  }
  return { planes: { width, height, classes }, end: at + cells * CLASS_COUNT * 4 };
}

function readFaces(view: DataView, faceCount: number, at: number): { faces: DetectBin["faces"]; end: number } {
  const faces: (readonly { x: number; y: number }[] | null)[] = [];
  for (let f = 0; f < faceCount; f += 1) {
    const face: { x: number; y: number }[] = [];
    for (let i = 0; i < FACE_POINTS; i += 1) face.push({ x: view.getFloat64(at + i * 16, true), y: view.getFloat64(at + i * 16 + 8, true) });
    faces.push(face);
    at += FACE_POINTS * 2 * 8;
  }
  return { faces, end: at };
}

function readCrops(view: DataView, cropCount: number, at: number): { crops: DetectBin["faceSegmentations"]; end: number } {
  const crops: DetectBin["faceSegmentations"] = [];
  for (let c = 0; c < cropCount; c += 1) {
    const faceIndex = view.getUint32(at, true);
    const crop = {
      left: view.getFloat32(at + 4, true), top: view.getFloat32(at + 8, true),
      width: view.getFloat32(at + 12, true), height: view.getFloat32(at + 16, true),
    };
    const maskWidth = view.getUint32(at + 20, true);
    const maskHeight = view.getUint32(at + 24, true);
    if (view.getUint32(at + 28, true) !== 0) throw new Error("detect.bin: crop reserved word must be zero");
    const read = readMasks(view, maskWidth, maskHeight, at + 32);
    crops.push({ faceIndex, crop, masks: read.planes });
    at = read.end;
  }
  return { crops, end: at };
}

/**
 * `.detect.bin` v1을 검출 데이터로 읽는다(scripts/retouch-golden/packDetect.mjs
 * 형식). 포즈는 texture 팩이 읽지 않아 건너뛰고, 얼굴·분할 kind가 없으면
 * 해당 자리를 null로 둔다(buildSkinTextureStagePack이 걸러 null 팩을 만든다).
 */
function decodeDetectionBytes(bytes: Uint8Array): DetectBin {
  const magic = bytes.length >= 4 && bytes[0] === 0x48 && bytes[1] === 0x54 && bytes[2] === 0x52 && bytes[3] === 0x44;
  if (bytes.length < HEADER_BYTES || !magic) throw new Error("detect.bin: not a .detect.bin");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (index: number) => view.getUint32(4 + index * 4, true);
  if (word(0) !== 1) throw new Error(`detect.bin: version ${word(0)}`);
  if (word(6) > 4 || word(7) > 4 || word(10) > 4) throw new Error("검출 파일의 인원수가 범위를 벗어납니다");
  let at = HEADER_BYTES;
  const read = readFaces(view, word(6), at);
  at = read.end + word(7) * POSE_POINTS * 3 * 8;
  const segmentation = word(5) & KIND_SEGMENTATION ? readMasks(view, word(8), word(9), at) : null;
  if (segmentation) at = segmentation.end;
  const crops = readCrops(view, word(10), at);
  if (crops.end !== bytes.length) throw new Error(`detect.bin: ${bytes.length - crops.end} trailing bytes`);
  return {
    original: { width: word(1), height: word(2) },
    faces: word(5) & KIND_FACE ? read.faces : read.faces.map(() => null),
    segmentation: segmentation?.planes ?? null,
    faceSegmentations: crops.crops,
  };
}

/** 얼굴 번호순 face-skin 평면. 얼굴이 유효하지 않으면 그 번호는 null이다. */
function faceSkinPlanes(decoded: DetectBin, width: number, height: number): FaceSkinPlane[] {
  const maskDetection: TextureMaskDetection = {
    faces: decoded.faces,
    segmentation: decoded.segmentation,
    faceSegmentations: decoded.faceSegmentations,
  };
  return decoded.faces.map((_, faceIndex) => textureFaceSkinPlane(maskDetection, faceIndex, width, height));
}

/**
 * `.detect.bin` 바이트에서 texture 단계의 검출 입력과 얼굴별 평면을 만든다.
 * 격자는 정본과 같은 MAX_EDGE 512 규칙을 따르고, 평면은 정본
 * buildSkinMasks(..., { neck: false, outline: "legacy" }).skin과 같다.
 * 바이트가 형식에 맞지 않으면 던진다(정본 디코더와 같은 동작).
 */
export function buildSkinTextureStageInput(bytes: Uint8Array): SkinTextureStageInput {
  const decoded = decodeDetectionBytes(bytes);
  const grid = gridSize(decoded.original.width, decoded.original.height);
  const segmentation = decoded.segmentation;
  const faceSkin = segmentation?.classes[3];
  const detection: SkinTextureDetection = {
    original: decoded.original,
    faces: decoded.faces,
    segmentation: faceSkin ? { width: segmentation.width, height: segmentation.height, faceSkin } : null,
  };
  return { detection, faceSkinPlanes: grid ? faceSkinPlanes(decoded, grid.width, grid.height) : [] };
}

/**
 * `.detect.bin` 바이트에서 texture 얼굴 팩을 만든다. 검출·평면 계산은
 * buildSkinTextureStageInput을 통과하고 팩 조립은 buildSkinTextureStagePack이
 * 한다. 얼굴·분할 결과가 없거나 선택이 범위 밖이면 null을 돌려준다.
 */
export function texturePackFromDetection(bytes: Uint8Array, selected: number, scope: SkinTextureScope): SkinTexturePack | null {
  const input = buildSkinTextureStageInput(bytes);
  return buildSkinTextureStagePack(input.detection, input.faceSkinPlanes, selected, scope);
}
