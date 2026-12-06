import { MASK_SIZE, SEGMENT_CLASSES, type DetectionResult, type Landmark, type SegmentationMasks } from "./detectTypes";
import { resampleMask } from "./detectScale";
import { createClassSampler } from "./faceSegmentation";

export type SemanticTarget = "person" | "background" | `person-${number}`;
export type SemanticPresence = "person" | "none" | "uncertain";

export interface WarpField {
  data: Float32Array;
  width: number;
  height: number;
}

export type SemanticData = string;

export interface SemanticSource {
  status: "idle" | "loading" | "ready" | "unsupported" | "failed";
  result: DetectionResult | null;
}

export interface SemanticSnapshot {
  data: SemanticData;
  presence: SemanticPresence;
}

const BACKGROUND_CLASS = SEGMENT_CLASSES.indexOf("background");
const HAIR_CLASS = SEGMENT_CLASSES.indexOf("hair");
const BODY_SKIN_CLASS = SEGMENT_CLASSES.indexOf("bodySkin");
const FACE_SKIN_CLASS = SEGMENT_CLASSES.indexOf("faceSkin");

const PRESENCE_HUMAN_CLASS_MAX = 0.3;

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function decodeSemanticData(data: SemanticData): Uint8Array | null {
  if (!data) return null;
  try {
    const binary = atob(data);
    if (binary.length !== MASK_SIZE * MASK_SIZE) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function semanticHasData(data: SemanticData): boolean {
  return decodeSemanticData(data) !== null;
}

export function semanticDigest(data: SemanticData): string {
  const bytes = decodeSemanticData(data);
  if (!bytes) return "";
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function snapshotSemanticData(segmentation: SegmentationMasks): SemanticData {
  const source = segmentation.classes[BACKGROUND_CLASS];
  if (!source) return "";
  const grid = segmentation.width === MASK_SIZE && segmentation.height === MASK_SIZE
    ? source
    : resampleMask(source, segmentation.width, segmentation.height, MASK_SIZE, MASK_SIZE);
  const bytes = new Uint8Array(MASK_SIZE * MASK_SIZE);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.round(Math.min(1, Math.max(0, grid[i])) * 255);
  return encodeBase64(bytes);
}

export function snapshotPersonSemanticData(result: DetectionResult, faceIndex: number): SemanticData {
  const mask = result.segmentation;
  const face = result.faces?.[faceIndex];
  if (!mask || !face) return "";
  const background = mask.classes[BACKGROUND_CLASS];
  const crop = result.faceSegmentations?.find((item) => item.faceIndex === faceIndex);
  if (!background) return "";
  const grid = mask.width === MASK_SIZE && mask.height === MASK_SIZE ? background : resampleMask(background, mask.width, mask.height, MASK_SIZE, MASK_SIZE);
  const sampleBackground = crop ? createClassSampler(result, faceIndex) : null;
  const center = face.reduce((sum, point) => ({ x: sum.x + point.x / face.length, y: sum.y + point.y / face.length }), { x: 0, y: 0 });
  const radius = Math.max(0.02, face.reduce((max, point) => Math.max(max, Math.hypot(point.x - center.x, point.y - center.y)), 0) * 3);
  const otherCenters = (result.faces ?? []).filter((_other, index) => index !== faceIndex).map((other) => other.reduce((sum, point) => ({ x: sum.x + point.x / other.length, y: sum.y + point.y / other.length }), { x: 0, y: 0 }));
  const bytes = new Uint8Array(MASK_SIZE * MASK_SIZE);
  for (let y = 0; y < MASK_SIZE; y += 1) for (let x = 0; x < MASK_SIZE; x += 1) {
    const u = (x + 0.5) / MASK_SIZE, v = (y + 0.5) / MASK_SIZE;
    const dx = (u - center.x) / radius;
    const dy = (v - center.y) / radius;
    const near = Math.max(0, Math.min(1, 1.2 - Math.hypot(dx, dy) / 2));
    const other = otherCenters.some((point) => Math.hypot(u - point.x, v - point.y) < radius * 0.45);
    const source = sampleBackground ? sampleBackground(BACKGROUND_CLASS, u, v) : grid[y * MASK_SIZE + x];
    bytes[y * MASK_SIZE + x] = other ? 255 : Math.round(source * (1 - near) * 255);
  }
  return encodeBase64(bytes);
}

export function createSemanticMask(target: SemanticTarget = "person"): {
  type: "semantic"; target: SemanticTarget; presence: SemanticPresence; feather: number; invert: boolean; data: SemanticData; digest: string;
} {
  return { type: "semantic", target, presence: "person", feather: 0, invert: false, data: "", digest: "" };
}

function humanClassMax(segmentation: SegmentationMasks): number {
  const planes = [HAIR_CLASS, BODY_SKIN_CLASS, FACE_SKIN_CLASS].map((index) => segmentation.classes[index]);
  if (planes.some((plane) => !plane)) return 1;
  let max = 0;
  for (const plane of planes) for (const value of plane) if (value > max) max = value;
  return max;
}

export function determinePresence(
  faces: Landmark[][] | null, poses: Landmark[][] | null, segmentation: SegmentationMasks | null,
): SemanticPresence {
  if ((faces?.length ?? 0) > 0 || (poses?.length ?? 0) > 0) return "person";
  if (faces === null || poses === null) return "uncertain";
  if (!segmentation) return "uncertain";
  return humanClassMax(segmentation) >= PRESENCE_HUMAN_CLASS_MAX ? "uncertain" : "none";
}

export function buildSemanticSnapshot(result: DetectionResult | null): SemanticSnapshot | null {
  if (!result?.segmentation) return null;
  const data = snapshotSemanticData(result.segmentation);
  if (!data) return null;
  return { data, presence: determinePresence(result.faces, result.poses, result.segmentation) };
}

function sampleChannel(bytes: Uint8Array, u: number, v: number): number {
  const px = Math.max(0, Math.min(MASK_SIZE - 1, u * MASK_SIZE - 0.5));
  const py = Math.max(0, Math.min(MASK_SIZE - 1, v * MASK_SIZE - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(MASK_SIZE - 1, x0 + 1);
  const y1 = Math.min(MASK_SIZE - 1, y0 + 1);
  const tx = px - x0;
  const ty = py - y0;
  const top = bytes[y0 * MASK_SIZE + x0] * (1 - tx) + bytes[y0 * MASK_SIZE + x1] * tx;
  const bottom = bytes[y1 * MASK_SIZE + x0] * (1 - tx) + bytes[y1 * MASK_SIZE + x1] * tx;
  return (top * (1 - ty) + bottom * ty) / 255;
}

function warpedSourceUv(warp: WarpField, u: number, v: number): { su: number; sv: number } {
  const { data, width, height } = warp;
  const px = Math.min(width - 1, Math.max(0, u * width - 0.5));
  const py = Math.min(height - 1, Math.max(0, v * height - 0.5));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = px - x0;
  const ty = py - y0;
  const at = (x: number, y: number, c: number) => data[(y * width + x) * 2 + c];
  const mx = at(x0, y0, 0) * (1 - tx) + at(x1, y0, 0) * tx;
  const mxBottom = at(x0, y1, 0) * (1 - tx) + at(x1, y1, 0) * tx;
  const my = at(x0, y0, 1) * (1 - tx) + at(x1, y0, 1) * tx;
  const myBottom = at(x0, y1, 1) * (1 - tx) + at(x1, y1, 1) * tx;
  return { su: u + (mx + (mxBottom - mx) * ty) - (px + 0.5) / width, sv: v + (my + (myBottom - my) * ty) - (py + 0.5) / height };
}

export function semanticField(
  target: SemanticTarget, data: SemanticData, width: number, height: number, warp?: WarpField | null, presence: SemanticPresence = "person",
): Float32Array {
  const out = new Float32Array(Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)));
  if (presence === "none") {
    out.fill(target === "background" ? 1 : 0);
    return out;
  }
  const bytes = decodeSemanticData(data);
  if (!bytes || out.length === 0) return out;
  const individual = target.startsWith("person-");
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    const { su, sv } = warp ? warpedSourceUv(warp, u, v) : { su: u, sv: v };
    const background = sampleChannel(bytes, su, sv);
    out[y * width + x] = target === "person" ? 1 - background : individual ? 1 - background : background;
  }
  return out;
}

export function warpFieldKey(warp: WarpField): string {
  const bytes = new Uint8Array(warp.data.buffer, warp.data.byteOffset, warp.data.byteLength);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return `${warp.width}x${warp.height}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
