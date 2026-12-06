// `.detect.bin` (layout in the header comment of packDetect.mjs, version 1) to and from a `DetectionResult`, so a warp case
// feeds the TypeScript engine and the Rust core (golden_dump) the same bytes. z is not stored (the warp does not read it) and
// decodes as 0; a NaN visibility decodes as `undefined`.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DETECT_DIR = fileURLToPath(new URL("../../output/retouch-golden/detect", import.meta.url));
const HEADER_BYTES = 48;
const KIND_BITS = { face: 1, pose: 2, segmentation: 4 };
const KINDS = /** @type {(keyof typeof KIND_BITS)[]} */ (Object.keys(KIND_BITS));
const FACE_POINTS = 478;
const POSE_POINTS = 33;
const CLASSES = 6;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A DetectionResult as `.detect.bin` bytes. */
export function encodeDetection(result) {
  const faces = result.faces ?? [], poses = result.poses ?? [], mask = result.segmentation, crops = result.faceSegmentations ?? [];
  for (const face of faces) if (face.length !== FACE_POINTS) throw new Error(`face has ${face.length} landmarks`);
  for (const pose of poses) if (pose.length !== POSE_POINTS) throw new Error(`pose has ${pose.length} landmarks`);
  const header = Buffer.alloc(HEADER_BYTES);
  header.write("HTRD", 0, "latin1");
  [1, result.original.width, result.original.height, result.input.width, result.input.height,
    result.kinds.reduce((bits, kind) => bits | KIND_BITS[kind], 0), faces.length, poses.length,
    mask ? mask.width : 0, mask ? mask.height : 0, crops.length].forEach((value, i) => header.writeUInt32LE(value, 4 + i * 4));
  const doubles = (values) => Buffer.from(new Float64Array(values).buffer);
  const planes = (masks) => masks.classes.map((plane) => Buffer.from(new Float32Array(plane).buffer));
  const parts = [header, ...faces.map((face) => doubles(face.flatMap((p) => [p.x, p.y]))),
    ...poses.map((pose) => doubles(pose.flatMap((p) => [p.x, p.y, p.visibility ?? NaN]))), ...(mask ? planes(mask) : [])];
  for (const crop of crops) {
    const head = Buffer.alloc(32);
    head.writeUInt32LE(crop.faceIndex, 0);
    [crop.crop.left, crop.crop.top, crop.crop.width, crop.crop.height].forEach((v, i) => head.writeFloatLE(v, 4 + i * 4));
    head.writeUInt32LE(crop.masks.width, 20);
    head.writeUInt32LE(crop.masks.height, 24);
    parts.push(head, ...planes(crop.masks));
  }
  return Buffer.concat(parts);
}

/** `.detect.bin` bytes as a DetectionResult (`imageId` is the given id). */
export function decodeDetection(bytes, imageId) {
  if (bytes.length < HEADER_BYTES || bytes.toString("latin1", 0, 4) !== "HTRD") throw new Error(`${imageId}: not a .detect.bin`);
  const [version, ow, oh, iw, ih, bits, faceCount, poseCount, maskW, maskH, cropCount] = Array.from({ length: 11 }, (_, i) => bytes.readUInt32LE(4 + i * 4));
  if (version !== 1) throw new Error(`${imageId}: .detect.bin version ${version}`);
  let at = HEADER_BYTES;
  const f64s = (count) => { const out = Array.from({ length: count }, (_, i) => bytes.readDoubleLE(at + i * 8)); at += count * 8; return out; };
  const masks = (width, height) => {
    const classes = Array.from({ length: CLASSES }, (_, c) => new Float32Array(bytes.buffer.slice(bytes.byteOffset + at + c * width * height * 4, bytes.byteOffset + at + (c + 1) * width * height * 4)));
    at += CLASSES * width * height * 4;
    return { width, height, classes };
  };
  const kinds = KINDS.filter((kind) => bits & KIND_BITS[kind]);
  const faces = Array.from({ length: faceCount }, () => { const v = f64s(FACE_POINTS * 2); return Array.from({ length: FACE_POINTS }, (_, i) => ({ x: v[i * 2], y: v[i * 2 + 1], z: 0 })); });
  const poses = Array.from({ length: poseCount }, () => {
    const v = f64s(POSE_POINTS * 3);
    return Array.from({ length: POSE_POINTS }, (_, i) => Number.isNaN(v[i * 3 + 2]) ? { x: v[i * 3], y: v[i * 3 + 1], z: 0 } : { x: v[i * 3], y: v[i * 3 + 1], z: 0, visibility: v[i * 3 + 2] });
  });
  const segmentation = bits & KIND_BITS.segmentation ? masks(maskW, maskH) : null;
  const faceSegmentations = Array.from({ length: cropCount }, () => {
    const faceIndex = bytes.readUInt32LE(at);
    const [left, top, width, height] = [0, 1, 2, 3].map((i) => bytes.readFloatLE(at + 4 + i * 4));
    const [w, h] = [bytes.readUInt32LE(at + 20), bytes.readUInt32LE(at + 24)];
    if (bytes.readUInt32LE(at + 28) !== 0) throw new Error(`${imageId}: .detect.bin crop reserved word must be zero`);
    at += 32;
    return { faceIndex, crop: { left, top, width, height }, masks: masks(w, h) };
  });
  if (at !== bytes.length) throw new Error(`${imageId}: .detect.bin has ${bytes.length - at} trailing bytes`);
  return {
    imageId, original: { width: ow, height: oh }, input: { width: iw, height: ih }, kinds,
    faces: bits & KIND_BITS.face ? faces : null, poses: bits & KIND_BITS.pose ? poses : null, segmentation,
    ...(cropCount ? { faceSegmentations } : {}),
  };
}

/** A G3 photo detection by id: the bytes and their sha256. Throws when the file is missing (the runner reports it, never skips). */
export function readDetectBin(id) {
  const bytes = readFileSync(`${DETECT_DIR}/${id}.detect.bin`);
  return { bytes, sha256: sha256(bytes) };
}
