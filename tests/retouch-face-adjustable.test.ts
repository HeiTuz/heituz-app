import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import {
  faceAdjustable, facesAdjustable, faceUnavailableReason, PROFILE_NOSE_OFFSET, SMALL_FACE_MIN_PX,
} from "../ui/src/lib/retouch/face/adjustable.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";
import { twoFaceDetection } from "./_retouchTwoFaceFixture.ts";

const real = realDetection();

/** The real face scaled about its centre to a given width in pixels of the (1080 px wide) fixture image. */
function scaledTo(widthPx: number): DetectionResult {
  const scale = widthPx / (Math.hypot((realLandmarks[454].x - realLandmarks[234].x) * real.original.width, (realLandmarks[454].y - realLandmarks[234].y) * real.original.height));
  const points = realLandmarks.map((p) => ({ ...p, x: 0.5 + (p.x - 0.5) * scale, y: 0.5 + (p.y - 0.5) * scale }));
  return { ...real, faces: [points] };
}

/** The nose tip moved so it sits `offset` half face widths from the middle of the face width ends. */
function turned(offset: number): DetectionResult {
  const points: Landmark[] = realLandmarks.map((p) => ({ ...p }));
  const mid = (points[234].x + points[454].x) / 2, half = (points[454].x - points[234].x) / 2;
  points[1] = { ...points[1], x: mid + offset * half };
  return { ...real, faces: [points] };
}

/** The same landmarks turned `degrees` about the face centre in the picture (roll), done in pixels so the face keeps its shape. */
function rolled(detection: DetectionResult, degrees: number): DetectionResult {
  const { width, height } = detection.original;
  const radians = degrees * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const [face] = detection.faces!;
  const cx = (face[234].x + face[454].x) / 2 * width, cy = (face[234].y + face[454].y) / 2 * height;
  const points = face.map((p) => {
    const dx = p.x * width - cx, dy = p.y * height - cy;
    return { ...p, x: (cx + dx * cos - dy * sin) / width, y: (cy + dx * sin + dy * cos) / height };
  });
  return { ...detection, faces: [points] };
}

describe("faceAdjustable", () => {
  it("says ok for the real frontal-ish face and for a 3/4 turn", () => {
    assert.deepEqual(faceAdjustable(real, 0), { ok: true });
    assert.deepEqual(faceAdjustable(turned(0.91), 0), { ok: true });
    assert.deepEqual(faceAdjustable(turned(-1.0), 0), { ok: true });
  });

  it("says profile past the turn limit, on either side", () => {
    assert.deepEqual(faceAdjustable(turned(PROFILE_NOSE_OFFSET + 0.05), 0), { ok: false, reason: "profile" });
    assert.deepEqual(faceAdjustable(turned(-(PROFILE_NOSE_OFFSET + 0.05)), 0), { ok: false, reason: "profile" });
    assert.deepEqual(faceAdjustable(turned(PROFILE_NOSE_OFFSET - 0.05), 0), { ok: true });
  });

  it("judges the turn along the width line, so a tilted frontal face stays ok and a tilted profile stays profile", () => {
    // 80 degrees of roll leaves a x gap of about a tenth of the image: over the engine's 2.5% gate, but under half the face width in x.
    const tilted = rolled(real, 80);
    const gap = Math.abs(tilted.faces![0][454].x - tilted.faces![0][234].x);
    assert.ok(gap > 0.025 && gap < 0.12, `x gap ${gap}`);
    assert.deepEqual(faceAdjustable(tilted, 0), { ok: true });
    for (const degrees of [-80, 45, 20]) assert.deepEqual(faceAdjustable(rolled(real, degrees), 0), { ok: true }, `${degrees} deg`);
    assert.deepEqual(faceAdjustable(rolled(turned(1.0), 60), 0), { ok: true });
    assert.deepEqual(faceAdjustable(rolled(turned(PROFILE_NOSE_OFFSET + 0.1), 60), 0), { ok: false, reason: "profile" });
  });

  it("says small below the pixel floor and at the engine gate, ok just above the floor", () => {
    assert.deepEqual(faceAdjustable(scaledTo(SMALL_FACE_MIN_PX - 2), 0), { ok: false, reason: "small" });
    assert.deepEqual(faceAdjustable(scaledTo(SMALL_FACE_MIN_PX + 2), 0), { ok: true });
    // A face 2% of the image wide is 80 px on a 4000 px image: above the pixel floor, but under the engine's 2.5% width gate.
    const wideImage: DetectionResult = { ...scaledTo(0.02 * real.original.width), original: { width: 4000, height: 3000 }, input: { width: 4000, height: 3000 } };
    const widthFraction = wideImage.faces![0][454].x - wideImage.faces![0][234].x;
    assert.ok(widthFraction < 0.025 && widthFraction * 4000 > SMALL_FACE_MIN_PX, `${widthFraction}`);
    assert.deepEqual(faceAdjustable(wideImage, 0), { ok: false, reason: "small" });
  });

  it("says outOfRange for a missing face, a bad index or unusable landmarks", () => {
    const outOfRange = { ok: false, reason: "outOfRange" };
    for (const index of [1, 3, -1, 0.5, Number.NaN]) assert.deepEqual(faceAdjustable(real, index), outOfRange);
    assert.deepEqual(faceAdjustable(null, 0), outOfRange);
    assert.deepEqual(faceAdjustable({ ...real, faces: null }, 0), outOfRange);
    assert.deepEqual(faceAdjustable({ ...real, faces: [realLandmarks.slice(0, 100)] }, 0), outOfRange);
    assert.deepEqual(faceAdjustable({ ...real, faces: [realLandmarks.map((p, i) => (i === 234 ? { ...p, x: Number.NaN } : p))] }, 0), outOfRange);
  });

  it("judges each face of a detection on its own", () => {
    const detection = twoFaceDetection();
    assert.deepEqual(facesAdjustable(detection), [{ ok: true }, { ok: true }]);
    const mixed = { ...detection, faces: [detection.faces![0], scaledTo(30).faces![0]] };
    assert.deepEqual(facesAdjustable(mixed), [{ ok: true }, { ok: false, reason: "small" }]);
    assert.deepEqual(facesAdjustable(null), []);
  });
});

describe("faceUnavailableReason", () => {
  it("names why the face tools cannot work, and gives null when one face can be adjusted", () => {
    assert.equal(faceUnavailableReason(null), "notDetected");
    assert.equal(faceUnavailableReason({ ...real, faces: null }), "notDetected");
    assert.equal(faceUnavailableReason({ ...real, faces: [] }), "noFace");
    assert.equal(faceUnavailableReason({ ...real, segmentation: null }), "noSegmentation");
    assert.equal(faceUnavailableReason(scaledTo(20)), "noneAdjustable");
    assert.equal(faceUnavailableReason(real), null);
    const mixed = { ...real, faces: [scaledTo(20).faces![0], realLandmarks] };
    assert.equal(faceUnavailableReason(mixed), null);
  });
});
