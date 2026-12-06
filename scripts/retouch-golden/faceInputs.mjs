// The synthetic detections the face lanes' cases use, by the name a case's `detection: { synthetic }` gives. The four detections of
// faceStageCases.mjs (the F0 map's inputs) come over under a `face-` prefix, plus three that exercise what the face stage reads and the
// others do not: no segmentation, no face, and a face crop segmentation. Like every synthetic detection they go through
// encodeDetection and decodeDetection (extractWarp.mjs loadDetection) so the TypeScript engine and the Rust core read the same bytes.
import { INPUTS, SYNTHETIC_INPUTS } from "./faceStageCases.mjs";
import { MEDIAPIPE_478 } from "../../ui/src/lib/retouch/face/topology.ts";

const CROP_SIDE = 64;

/** The detection's content cut out to a square (in pixels) crop of `scale` face widths around the face's centre: rectangle and resampled planes. */
function faceCrop(base, faceIndex, scale) {
  const points = base.faces[faceIndex];
  const left = points[234].x, right = points[454].x, top = points[10].y, bottom = points[152].y;
  const width = Math.fround(Math.min(1, (right - left) * scale));
  const height = Math.fround(Math.min(1, width * base.original.width / base.original.height));
  const rect = { left: Math.fround(Math.max(0, Math.min(1 - width, (left + right) / 2 - width / 2))), top: Math.fround(Math.max(0, Math.min(1 - height, (top + bottom) / 2 - height / 2))), width, height };
  const mask = base.segmentation;
  const planes = mask.classes.map(() => new Float32Array(CROP_SIDE * CROP_SIDE));
  for (let y = 0; y < CROP_SIDE; y += 1) for (let x = 0; x < CROP_SIDE; x += 1) {
    const sx = Math.min(mask.width - 1, Math.floor((rect.left + (x + 0.5) / CROP_SIDE * rect.width) * mask.width));
    const sy = Math.min(mask.height - 1, Math.floor((rect.top + (y + 0.5) / CROP_SIDE * rect.height) * mask.height));
    mask.classes.forEach((plane, c) => { planes[c][y * CROP_SIDE + x] = plane[sy * mask.width + sx]; });
  }
  // hair and body skin swapped: the crop must not agree with the global mask, or a lane that read the wrong one would pass
  [planes[1], planes[2]] = [planes[2], planes[1]];
  return { faceIndex, crop: rect, masks: { width: CROP_SIDE, height: CROP_SIDE, classes: planes } };
}

// 얼굴 피부 마스크가 타원의 가운데에서 끝난다. 아래로 치우친 v3 기준점 때문에 크기 단계 안에서 접힘이 생긴다.
function sizeFoldDetection() {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.45, z: 0 }));
  MEDIAPIPE_478.faceOval.forEach((index, i, oval) => {
    const angle = i * 2 * Math.PI / oval.length;
    points[index] = { x: Math.fround(0.5 + 0.14 * Math.sin(angle)), y: Math.fround(0.45 - 0.18 * Math.cos(angle)), z: 0 };
  });
  points[8] = { x: 0.5, y: 0.91, z: 0 };
  const side = 128;
  const classes = Array.from({ length: 6 }, () => new Float32Array(side * side));
  for (let y = 0; y < side; y++) classes[y < 59 ? 3 : 0].fill(1, y * side, (y + 1) * side);
  const dims = { width: 1280, height: 1280 };
  return { imageId: "size-fold", original: dims, input: dims, kinds: ["face", "segmentation"], faces: [points], poses: null,
    segmentation: { width: side, height: side, classes } };
}

function headRowDetection(width, offset = 0) {
  const base = INPUTS.pose.make();
  const faces = offset === 0 ? base.faces : base.faces.map((face) => face.map((point) => ({ ...point, x: point.x + offset })));
  return { ...base, faces, original: { width, height: 256000 } };
}

function headWristDetection() {
  const base = INPUTS.pose.make();
  const pose = base.poses[0].slice();
  // 두 손목은 각기 다른 변형 띠에 놓인다. 신뢰도가 정확히 0.5인 손목은 보호하지 않는다.
  pose[15] = { x: 0.743, y: 0.43, z: 0, visibility: 0.5 };
  pose[16] = { x: 0.306, y: 0.441, z: 0, visibility: 1 };
  return { ...base, poses: [pose] };
}

function headMinWidthDetection() {
  const base = INPUTS.pose.make();
  const [points] = base.faces;
  const left = points[234].x;
  const scale = 0.025 / (points[454].x - left);
  const face = points.map((point) => ({ ...point, x: 0.025 + (point.x - left) * scale, y: 0.4 + (point.y - 0.37) * scale }));
  // 이 뺄셈의 f64 값은 정확히 0.025다. 문맥을 거절하면 손목 보호가 사라진다.
  face[234].x = 0.025;
  face[454].x = 0.05;
  const pose = base.poses[0].slice();
  pose[15] = { x: 0.045, y: 0.4, z: 0, visibility: 1 };
  pose[16] = { ...pose[16], visibility: 0 };
  const classes = Array.from({ length: 6 }, (_, index) => new Float32Array(4).fill(index === 3 ? 1 : 0));
  return { ...base, faces: [face], poses: [pose], segmentation: { width: 2, height: 2, classes } };
}

function withContourWidth(widthPx) {
  const base = INPUTS.plain.make();
  const size = { width: 256, height: 256 };
  const [left, right] = MEDIAPIPE_478.widthEnds;
  const [a, b] = [base.faces[0][left], base.faces[0][right]];
  const width = widthPx / size.width;
  const scale = width / (b.x - a.x);
  const face = base.faces[0].map((p) => ({ ...p, x: 0.5 + (p.x - (a.x + b.x) / 2) * scale, y: 0.375 + (p.y - (a.y + b.y) / 2) * scale }));
  face[left] = { ...face[left], x: 0.5 - width / 2, y: 0.375 };
  face[right] = { ...face[right], x: 0.5 + width / 2, y: 0.375 };
  return { ...base, original: size, input: size, faces: [face] };
}

function profileContour() {
  const base = INPUTS.plain.make();
  const { eyeOuter, eyeInner, noseBridgeTop, widthEnds } = MEDIAPIPE_478;
  const face = base.faces[0].slice();
  for (const i of [...eyeOuter, ...eyeInner]) face[i] = { ...face[i], y: 0.328125 };
  const [left, right] = widthEnds.map((i) => face[i].x);
  face[noseBridgeTop] = { ...face[noseBridgeTop], x: left - (right - left) / 16 };
  return { ...base, faces: [face] };
}

function flatContour() {
  const base = INPUTS.plain.make();
  const { contourPath, noseTip } = MEDIAPIPE_478;
  const face = base.faces[0].slice();
  const y = 0.4375;
  contourPath.forEach((i, k) => { face[i] = { ...face[i], x: 0.25 + 0.5 * k / (contourPath.length - 1), y }; });
  face[noseTip] = { ...face[noseTip], y };
  return { ...base, faces: [face] };
}

function halfWeightContour() {
  const base = INPUTS.plain.make();
  const classes = Array.from({ length: 6 }, (_, kind) => Float32Array.of(kind === 0 || kind === 3 ? 0.5 : 0));
  return { ...base, segmentation: { width: 1, height: 1, classes } };
}

/** name -> make(): a DetectionResult. */
export const FACE_SYNTHETIC = {
  "face-f5-half-below": () => headRowDetection(256999),
  "face-f5-half-above": () => headRowDetection(257001),
  // 같은 종횡비에서도 상자 좌표의 뺄셈이 128.5 바로 아래 또는 정확히 128.5를 만든다.
  "face-f5-half-near-below": () => headRowDetection(257000),
  "face-f5-half-tie": () => headRowDetection(257000, -1 / 128),
  "face-f5-wrist-visibility": headWristDetection,
  "face-f5-width-at-min": headMinWidthDetection,
  ...Object.fromEntries(SYNTHETIC_INPUTS.map((name) => [`face-${name}`, () => INPUTS[name].make()])),
  "face-f2c-hand": () => {
    const base = INPUTS.pose.make();
    const chin = base.faces[0][152];
    const pose = base.poses[0];
    for (const [i, dx, dy] of [[15, 0.02, 0.04], [17, 0.0, 0.01], [19, 0.02, 0.01], [21, 0.04, 0.01]]) {
      pose[i] = { x: chin.x + dx, y: chin.y + dy, z: 0, visibility: 1 };
    }
    return base;
  },
  // the pose input with segmentation not requested (kinds lacks it, the mask is null)
  "face-nomask": () => { const base = INPUTS.pose.make(); return { ...base, kinds: base.kinds.filter((kind) => kind !== "segmentation"), segmentation: null }; },
  // faces requested and none found; the pose and the mask are still there
  "face-noface": () => ({ ...INPUTS.pose.make(), faces: [] }),
  // the pose input with a crop segmentation of face 0
  "face-crop": () => { const base = INPUTS.pose.make(); return { ...base, faceSegmentations: [faceCrop(base, 0, 1.6)] }; },
  "face-contour-width-8": () => withContourWidth(8),
  "face-contour-width-over-8": () => withContourWidth(8.5),
  "face-contour-profile": profileContour,
  "face-contour-flat": flatContour,
  "face-contour-half-weight": halfWeightContour,
  "face-size-fold": sizeFoldDetection,
};
