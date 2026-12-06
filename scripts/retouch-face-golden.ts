import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { faceContour, contourBands } from "../ui/src/lib/retouch/face/referenceContour.ts";
import { buildFaceSizeMesh, faceSizeAnchor } from "../ui/src/lib/retouch/face/faceSizeMesh.ts";
import { FACE_BLOB_SPECS, faceBlobFrames } from "../ui/src/lib/retouch/face/featureBlobGeometry.ts";
import { matchingPose } from "../ui/src/lib/retouch/face/context.ts";
import { DEFAULT_FACE, FACE_KEYS, withFaceLink, withFaceValue, type FaceAdjustment, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { buildPortraitMask } from "../ui/src/lib/retouch/portraitTone.ts";
import { faceWidth, mouthOpen } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinMasks } from "../ui/src/lib/retouch/skinMask.ts";
import { buildSkinTexturePack } from "../ui/src/lib/retouch/skinTexturePack.ts";
import { realDetection, realLandmarks } from "../tests/_retouchFaceRealFixture.ts";

const SIZE = 160;
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value, (_k, v) => ArrayBuffer.isView(v) && !(v instanceof DataView) ? Array.from(v as unknown as ArrayLike<number>) : v)).digest("hex");
const bytes = (data: Float32Array): string => createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex");

function withPose(base: DetectionResult, extraFace = false): DetectionResult {
  const face = base.faces![0]!;
  const fw = Math.abs(face[454]!.x - face[234]!.x);
  const cx = (face[454]!.x + face[234]!.x) / 2;
  const chin = face[152]!;
  const pose: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  pose[0] = { ...face[1]!, visibility: 1 };
  pose[11] = { x: cx + fw * 1.5, y: chin.y + fw * 0.9, z: 0, visibility: 1 };
  pose[12] = { x: cx - fw * 1.5, y: chin.y + fw * 0.9, z: 0, visibility: 1 };
  pose[15] = { x: cx + fw * 2.4, y: chin.y + fw * 2.4, z: 0, visibility: 1 };
  pose[16] = { x: cx - fw * 2.4, y: chin.y + fw * 2.4, z: 0, visibility: 1 };
  const faces = extraFace ? [face, face.map((p) => ({ ...p, x: p.x + 0.4 * fw * 3 > 1 ? p.x - 0.5 : p.x + 0.35 }))] : [face];
  const mask = base.segmentation!;
  const classes = mask.classes.map((plane) => plane.slice());
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    const px = (x + 0.5) / mask.width, py = (y + 0.5) / mask.height;
    if (py > chin.y + 0.01 && Math.abs(px - cx) < fw * 1.4) {
      for (const plane of classes) plane[y * mask.width + x] = 0;
      classes[2]![y * mask.width + x] = 1;
    }
  }
  return { ...base, faces, poses: [pose], segmentation: { ...mask, classes }, kinds: ["face", "pose", "segmentation"] };
}

const detections: Record<string, DetectionResult> = {
  plain: realDetection(),
  pose: withPose(realDetection()),
  crowd: withPose(realDetection(), true),
};

function render(face: FaceAdjustment, detection: DetectionResult): string {
  const map = bodyDisplacement(DEFAULT_BODY, SIZE, SIZE);
  applyFaceWarp(map.data, SIZE, SIZE, face, detection);
  return bytes(map.data);
}

let seed = 20261023;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;

const out: Record<string, string> = {};
const t0 = Date.now();

for (const key of FACE_KEYS) for (const value of [-100, -50, 50, 100]) {
  const face = withFaceValue(DEFAULT_FACE, key, value);
  out["warp.pose." + key + "." + value] = render(face, detections.pose!);
}
for (const key of FACE_KEYS) for (const value of [-100, 100]) out["warp.plain." + key + "." + value] = render(withFaceValue(DEFAULT_FACE, key, value), detections.plain!);

const versionSets: Partial<FaceAdjustment>[] = [
  { contourVersion: undefined, featureVersion: undefined }, { contourVersion: 1, featureVersion: 2 }, { contourVersion: 2, featureVersion: 2 },
  { contourVersion: 3, featureVersion: 3 }, { contourVersion: 4, featureVersion: 4 }, { contourVersion: 3, featureVersion: 2 },
  { contourVersion: 2, featureVersion: 4 }, { contourVersion: 4, featureVersion: 3 },
];
versionSets.forEach((versions, index) => {
  for (const key of FACE_KEYS) for (const value of [-100, 100]) {
    const base = withFaceValue(DEFAULT_FACE, key, value);
    const face: FaceAdjustment = { ...base, ...versions, faceSizeVersion: (1 + (index % 3)) as 1 | 2 | 3, eyeSizeVersion: (1 + (index % 2)) as 1 | 2, faceWidthVersion: (1 + (index % 4)) as 1 | 2 | 3 | 4 };
    for (const field of ["contourVersion", "featureVersion"] as const) if (face[field] === undefined) delete face[field];
    out["warp.version" + index + "." + key + "." + value] = render(face, detections.pose!);
  }
});

const paired = FACE_KEYS.filter((key) => withFaceLink(DEFAULT_FACE, key, false) !== DEFAULT_FACE);
for (const key of paired) {
  let face = withFaceLink(DEFAULT_FACE, key, false);
  face = withFaceValue(face, key, 60, "left");
  face = withFaceValue(face, key, -40, "right");
  out["warp.unlinked." + key] = render(face, detections.pose!);
}

for (let n = 0; n < 60; n += 1) {
  let face: FaceAdjustment = { ...DEFAULT_FACE, ...pick(versionSets) };
  for (const field of ["contourVersion", "featureVersion"] as const) if (face[field] === undefined) delete face[field];
  const count = 3 + Math.floor(random() * 10);
  for (let k = 0; k < count; k += 1) {
    const key: FaceKey = pick(FACE_KEYS);
    if (random() < 0.25) { face = withFaceLink(face, key, false); face = withFaceValue(face, key, Math.round(random() * 200 - 100), pick(["left", "right"] as const)); }
    else face = withFaceValue(face, key, Math.round(random() * 200 - 100));
  }
  out["warp.combo" + n] = render(face, pick([detections.pose!, detections.crowd!]));
}

const face0 = realLandmarks;
out["fn.faceContour"] = digest(faceContour(face0, 1536, 2048));
const contour = faceContour(face0, 1536, 2048);
out["fn.contourBands"] = digest(contour ? contourBands(contour) : null);
out["fn.faceSizeAnchor"] = digest(faceSizeAnchor(face0));
for (const value of [-100, -30, 45, 100]) for (const version of [2, 3] as const) out["fn.faceSizeMesh." + value + "." + version] = digest(buildFaceSizeMesh(face0, value, version));
out["fn.faceBlobFrames"] = digest(Object.entries(FACE_BLOB_SPECS).map(([key, spec]) => [key, spec!.blobs.map((blob) => faceBlobFrames(face0.map((p) => ({ x: p.x * 1536, y: p.y * 2048 })), blob, 0.03, -0.02))]));
out["fn.matchingPose"] = digest([matchingPose(face0, detections.pose!), matchingPose(face0, detections.plain!), matchingPose(face0, detections.crowd!)]);
out["fn.faceWidth"] = digest([faceWidth(face0), mouthOpen(face0, detections.plain!)]);
for (const [name, detection] of Object.entries(detections)) {
  for (const scope of ["face", "all"] as const) {
    const masks = buildSkinMasks(detection, 0, scope, 192, 256);
    out["skin.masks." + name + "." + scope] = digest(Object.fromEntries(Object.entries(masks).map(([k, v]) => [k, typeof v === "object" && v !== null && "data" in v ? bytes((v as { data: Float32Array }).data) : v])));
    out["skin.texture." + name + "." + scope] = digest(buildSkinTexturePack(detection, 0, scope));
  }
  const portrait = buildPortraitMask(detection, 0, 192, 256);
  out["skin.portrait." + name] = digest(Object.fromEntries(Object.entries(portrait).map(([k, v]) => [k, typeof v === "object" && v !== null && "data" in v ? bytes((v as { data: Float32Array }).data) : v])));
}

const all = createHash("sha256").update(Object.keys(out).sort().map((k) => k + "=" + out[k]).join("\n")).digest("hex");
const target = process.argv[2];
if (target) writeFileSync(target, JSON.stringify({ count: Object.keys(out).length, digest: all, entries: out }, null, 1));
console.log(Object.keys(out).length + " entries, digest " + all + ", " + ((Date.now() - t0) / 1000).toFixed(1) + "s");
