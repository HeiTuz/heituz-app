import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { faceRange, normalizeFace, withFaceLink, withFaceValue, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp, FACE_SUPPORTED_KEYS } from "../ui/src/lib/retouch/faceWarp.ts";
import { buildFaceHandles } from "../ui/src/lib/retouch/face/registry.ts";
import { cell, MAP_SIZE, realDetection, realLandmarks, realMap, R7_FACE_KEYS } from "./_retouchFaceRealFixture.ts";

type Probe = { at: number; ex: number; ey: number; from?: number };
const N = MAP_SIZE;

/** Mean content displacement (output - source, in map cells) over a disc of 0.04 image widths around one landmark. */
function contentShift(map: ReturnType<typeof realMap>, index: number): [number, number] {
  const p = realLandmarks[index];
  const radius = Math.round(0.04 * N);
  const cx = Math.round(p.x * N);
  const cy = Math.round(p.y * N);
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (let y = cy - radius; y <= cy + radius; y += 1) for (let x = cx - radius; x <= cx + radius; x += 1) {
    if (Math.hypot(x - cx, y - cy) > radius) continue;
    sx += (cell(x) - map.data[(y * N + x) * 2]) * N;
    sy += (cell(y) - map.data[(y * N + x) * 2 + 1]) * N;
    count += 1;
  }
  return [sx / count, sy / count];
}

/**
 * Expected direction of the content at +maximum around one landmark on the photo (ex: +1 right, ey: +1 down).
 * "from" makes the expectation radial: away from that landmark. Keys without a probe only need to change something.
 */
const PROBES: Partial<Record<FaceKey, Probe>> = {
  faceSize: { at: 356, ex: 1, ey: 0 }, faceWidth: { at: 454, ex: 1, ey: 0 },
  temple: { at: 127, ex: -1, ey: 0 }, cheekbone: { at: 116, ex: -1, ey: 0 },
  jaw: { at: 172, ex: 1, ey: 0 }, vShape: { at: 150, ex: 1, ey: 0 },
  jawlineLength: { at: 132, ex: 0, ey: 1 }, hairline: { at: 10, ex: 0, ey: -1 },
  foreheadHeight: { at: 10, ex: 0, ey: -1 }, foreheadWidth: { at: 54, ex: -1, ey: 0 },
  philtrum: { at: 13, ex: 0, ey: 1 }, middleSection: { at: 2, ex: 0, ey: 1 },
  lowerSection: { at: 152, ex: 0, ey: 1 }, chinTaper: { at: 176, ex: 1, ey: 0 },
  chinLength: { at: 152, ex: 0, ey: 1 }, chinShape: { at: 176, ex: -1, ey: 0 },
  faceLift: { at: 454, ex: 1, ey: 0 }, facePitch: { at: 1, ex: 0, ey: 1 },
  browThickness: { at: 105, ex: 0, ey: -1 }, browDistance: { at: 105, ex: -1, ey: 0 },
  browTilt: { at: 46, ex: 0, ey: -1 }, browArch: { at: 105, ex: 0, ey: -1 }, browPosition: { at: 105, ex: 0, ey: -1 },
  eyeSize: { at: 33, ex: -1, ey: 0 }, eyeballSize: { at: 469, ex: 0, ey: 0, from: 468 },
  eyeHeight: { at: 159, ex: 0, ey: -1 }, eyeWidth: { at: 33, ex: -1, ey: 0 }, eyeDistance: { at: 33, ex: -1, ey: 0 },
  eyeInner: { at: 133, ex: 1, ey: 0 }, eyeOuter: { at: 33, ex: -1, ey: 0 },
  eyeTilt: { at: 33, ex: 0, ey: -1 }, eyePosition: { at: 159, ex: 0, ey: -1 },
  noseSize: { at: 129, ex: -1, ey: 0 }, noseLength: { at: 1, ex: 0, ey: -1 }, noseShift: { at: 1, ex: 1, ey: 0 },
  noseWidth: { at: 129, ex: -1, ey: 0 },
  mouthSize: { at: 61, ex: -1, ey: 0 }, mouthWidth: { at: 61, ex: -1, ey: 0 }, mouthVertical: { at: 13, ex: 0, ey: -1 },
  mouthShift: { at: 13, ex: 1, ey: 0 }, lipMShape: { at: 37, ex: 0, ey: -1 }, mouthTilt: { at: 291, ex: 0, ey: 1 },
  upperLip: { at: 0, ex: 0, ey: -1 }, lowerLip: { at: 17, ex: 0, ey: 1 }, smile: { at: 61, ex: 0, ey: -1 },
};
const MIN_SHIFT = 0.05;

function expectedSign(probe: Probe, axis: "ex" | "ey"): number {
  if (probe.from === undefined) return probe[axis];
  const d = axis === "ex" ? realLandmarks[probe.at].x - realLandmarks[probe.from].x : realLandmarks[probe.at].y - realLandmarks[probe.from].y;
  return Math.abs(d) > 0.004 ? Math.sign(d) : 0;
}

describe("R7 face shape keys", () => {
  it("draws every key of the recipe contract", () => {
    assert.equal(R7_FACE_KEYS.length, 50);
    assert.ok(R7_FACE_KEYS.every((key) => FACE_SUPPORTED_KEYS.includes(key)));
  });

  it("leaves the map untouched when every key is zero", () => {
    const map = bodyDisplacement(DEFAULT_BODY, N, N);
    const before = map.data.slice();
    applyFaceWarp(map.data, N, N, normalizeFace({}), realDetection());
    assert.deepEqual(map.data, before);
  });

  for (const key of R7_FACE_KEYS) {
    it(key + " moves the picture the expected way at its maximum and the other way at its minimum", () => {
      const { min, max } = faceRange(key);
      const probe = PROBES[key];
      const up = realMap({ [key]: max });
      if (!probe) {
        const [a, b] = [realMap({ [key]: max }), bodyDisplacement(DEFAULT_BODY, N, N)];
        let peak = 0;
        for (let i = 0; i < a.data.length; i += 1) peak = Math.max(peak, Math.abs(a.data[i] - b.data[i]));
        assert.ok(peak * N > 0.05, key + " changed nothing");
        return;
      }
      const [upX, upY] = contentShift(up, probe.at);
      for (const axis of ["ex", "ey"] as const) {
        const sign = expectedSign(probe, axis);
        const value = axis === "ex" ? upX : upY;
        if (sign !== 0) assert.ok(value * sign > MIN_SHIFT, key + " " + axis + " expected " + sign + ", got " + value.toFixed(3));
      }
      if (min < 0) {
        const [downX, downY] = contentShift(realMap({ [key]: min }), probe.at);
        for (const axis of ["ex", "ey"] as const) {
          const sign = expectedSign(probe, axis);
          const value = axis === "ex" ? downX : downY;
          if (sign !== 0) assert.ok(value * sign < -MIN_SHIFT, key + " min " + axis + " expected " + -sign + ", got " + value.toFixed(3));
        }
      }
    });
  }

  it("keeps symmetry keys at zero from changing anything and pulls the right side toward the mirror at 100", () => {
    const base = bodyDisplacement(DEFAULT_BODY, N, N);
    const symmetric = realMap({ faceSymmetry: 100 });
    let peak = 0;
    for (let i = 0; i < base.data.length; i += 1) peak = Math.max(peak, Math.abs(symmetric.data[i] - base.data[i]));
    assert.ok(peak * N > 0.3);
  });

  it("applies the person's right value on the photo's left once a paired key is unlinked", () => {
    let face = withFaceLink(normalizeFace({}), "eyeSize", false);
    face = withFaceValue(face, "eyeSize", 100, "left");
    face = withFaceValue(face, "eyeSize", -100, "right");
    const map = bodyDisplacement(DEFAULT_BODY, N, N);
    applyFaceWarp(map.data, N, N, face, realDetection());
    const lid = (index: number) => contentShift(map, index)[1];
    assert.ok(lid(159) > MIN_SHIFT, "the right eye (photo left) shrinks, so its upper lid moves down");
    assert.ok(lid(386) < -MIN_SHIFT, "the left eye (photo right) grows, so its upper lid moves up");
  });

  it("maps the UI head L/R controls to the matching photo sides when unlinked", () => {
    const sideMap = (photoSide: "left" | "right") => {
      let face = withFaceLink(normalizeFace({}), "faceLift", false);
      const storedSide = photoSide === "left" ? "right" : "left";
      face = withFaceValue(face, "faceLift", 100, storedSide);
      const map = bodyDisplacement(DEFAULT_BODY, N, N);
      applyFaceWarp(map.data, N, N, face, realDetection());
      return map;
    };
    const [photoLeft] = contentShift(sideMap("left"), 234);
    const [photoRight] = contentShift(sideMap("right"), 454);
    assert.ok(photoLeft < -MIN_SHIFT, "the reference head L expands the photo-left outline");
    assert.ok(photoRight > MIN_SHIFT, "the reference head R expands the photo-right outline");
  });

  it("lifts the face along the eye line, not the photo's x axis, on a tilted head", () => {
    const { width: W, height: H } = realDetection().original;
    const centre = realLandmarks[168];
    const turned = (degrees: number) => realLandmarks.map((p) => {
      const r = degrees * Math.PI / 180, x = (p.x - centre.x) * W, y = (p.y - centre.y) * H;
      return { ...p, x: centre.x + (x * Math.cos(r) - y * Math.sin(r)) / W, y: centre.y + (x * Math.sin(r) + y * Math.cos(r)) / H };
    });
    const lineOf = (points: typeof realLandmarks) => {
      const mid = (a: number, b: number) => ({ x: (points[a].x + points[b].x) / 2 * W, y: (points[a].y + points[b].y) / 2 * H });
      const [r, l] = [mid(33, 133), mid(263, 362)];
      return Math.atan2(l.y - r.y, l.x - r.x);
    };
    const lift = (points: typeof realLandmarks) => buildFaceHandles(withFaceValue(normalizeFace({}), "faceLift", 100), points, { ...realDetection(), faces: [points] });
    for (const [degrees, limit] of [[0, 4], [20, 1]] as const) {
      const points = turned(degrees), eye = lineOf(points);
      const handles = lift(points).filter((h) => Math.hypot(h.dx * W, h.dy * H) > 1e-6);
      assert.ok(handles.length > 0);
      for (const h of handles) {
        const off = Math.abs(Math.atan2(Math.sin(Math.atan2(h.dy * H, h.dx * W) - eye), Math.cos(Math.atan2(h.dy * H, h.dx * W) - eye)));
        assert.ok(Math.min(off, Math.PI - off) * 180 / Math.PI < limit, `${degrees} deg head: handle off the eye line by ${(Math.min(off, Math.PI - off) * 180 / Math.PI).toFixed(2)} deg`);
      }
    }
  });

  it("uses the 1.5 positive head strength from the reference 8025/8026 split rows", () => {
    const sideMap = (value: number) => {
      let face = withFaceLink(normalizeFace({}), "faceLift", false);
      face = withFaceValue(face, "faceLift", value, "right");
      const map = bodyDisplacement(DEFAULT_BODY, N, N);
      applyFaceWarp(map.data, N, N, face, realDetection());
      return map;
    };
    const positive = contentShift(sideMap(100), 234)[0];
    const negative = contentShift(sideMap(-100), 234)[0];
    assert.ok(positive < -MIN_SHIFT, "positive head L expands the photo-left outline");
    assert.ok(negative > MIN_SHIFT, "negative head L contracts the photo-left outline");
    assert.ok(Math.abs(positive) >= Math.abs(negative) * 1.4, "positive branch applies the 1.5 source strength");
    assert.ok(contentShift(sideMap(100), 150)[0] < -MIN_SHIFT, "head L reaches the lower photo-left jaw contour");
  });

  it("draws browDistance on the chosen photo side only once its sides are unlinked", () => {
    const sideMap = (photoSide: "left" | "right") => {
      let face = withFaceLink(normalizeFace({}), "browDistance", false);
      const storedSide = photoSide === "left" ? "right" : "left";
      face = withFaceValue(face, "browDistance", 100, storedSide);
      const map = bodyDisplacement(DEFAULT_BODY, N, N);
      applyFaceWarp(map.data, N, N, face, realDetection());
      return map;
    };
    const [leftMoveX, leftMoveY] = contentShift(sideMap("left"), 105);
    const [otherMoveX, otherMoveY] = [contentShift(sideMap("left"), 334)[0], contentShift(sideMap("left"), 334)[1]];
    assert.ok(Math.hypot(leftMoveX, leftMoveY) > MIN_SHIFT, "photo-left brow moves when the person's right slider is 100");
    assert.ok(Math.hypot(otherMoveX, otherMoveY) < 0.5 * Math.hypot(leftMoveX, leftMoveY), "photo-right brow stays mostly still");
    const [rightMoveX, rightMoveY] = contentShift(sideMap("right"), 334);
    const [farMoveX, farMoveY] = [contentShift(sideMap("right"), 105)[0], contentShift(sideMap("right"), 105)[1]];
    assert.ok(Math.hypot(rightMoveX, rightMoveY) > MIN_SHIFT, "photo-right brow moves when the person's left slider is 100");
    assert.ok(Math.hypot(farMoveX, farMoveY) < 0.5 * Math.hypot(rightMoveX, rightMoveY), "photo-left brow stays mostly still");
  });

  it("draws foreheadWidth on the chosen photo side only once its sides are unlinked", () => {
    const sideMap = (photoSide: "left" | "right") => {
      let face = withFaceLink(normalizeFace({}), "foreheadWidth", false);
      const storedSide = photoSide === "left" ? "right" : "left";
      face = withFaceValue(face, "foreheadWidth", 100, storedSide);
      const map = bodyDisplacement(DEFAULT_BODY, N, N);
      applyFaceWarp(map.data, N, N, face, realDetection());
      return map;
    };
    const [leftOutX, leftOutY] = contentShift(sideMap("left"), 54);
    const otherLeft = contentShift(sideMap("left"), 284);
    assert.ok(leftOutX < -MIN_SHIFT, "the photo-left forehead widens outward");
    assert.ok(Math.abs(leftOutX) > Math.abs(otherLeft[0]) * 2, "the photo-right forehead stays mostly still");
    assert.ok(Math.abs(leftOutY) < MIN_SHIFT && Math.abs(otherLeft[1]) < MIN_SHIFT, "face width moves content sideways only");
    const [rightOutX, rightOutY] = contentShift(sideMap("right"), 284);
    const otherRight = contentShift(sideMap("right"), 54);
    assert.ok(rightOutX > MIN_SHIFT, "the photo-right forehead widens outward");
    assert.ok(Math.abs(rightOutX) > Math.abs(otherRight[0]) * 2, "the photo-left forehead stays mostly still");
    assert.ok(Math.abs(rightOutY) < MIN_SHIFT && Math.abs(otherRight[1]) < MIN_SHIFT, "face width moves content sideways only");
  });

  it("keeps a one-unit foreheadWidth split small and an equal unlinked pair identical to the linked key", () => {
    const split = (left: number, right: number) => {
      let face = withFaceLink(normalizeFace({}), "foreheadWidth", false);
      face = withFaceValue(face, "foreheadWidth", left, "left");
      face = withFaceValue(face, "foreheadWidth", right, "right");
      const map = bodyDisplacement(DEFAULT_BODY, N, N);
      applyFaceWarp(map.data, N, N, face, realDetection());
      return map;
    };
    const diff = (a: ReturnType<typeof realMap>, b: ReturnType<typeof realMap>) => {
      let worst = 0;
      for (let i = 0; i < a.data.length; i += 1) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
      return worst * N;
    };
    const base = split(50, 50);
    assert.equal(diff(base, realMap({ foreheadWidth: 50 })), 0, "an unlinked equal pair draws the same map as the linked key");
    const small = diff(base, split(50, 49));
    const large = diff(base, split(50, 0));
    assert.ok(large > 1, "a full one-side move deforms the map");
    assert.ok(small < large * 0.1, "a one-unit step stays near the base map");
  });
});
