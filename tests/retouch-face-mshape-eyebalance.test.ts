import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, withFaceValue, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";
import { topologyOf } from "../ui/src/lib/retouch/face/topology.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";
import type { DetectionResult } from "../ui/src/lib/retouch/detectTypes.ts";
import { realDetection, realLandmarks as L } from "./_retouchFaceRealFixture.ts";

// The app's own map size (composeWarp with no explicit size) and the fold test of face/foldGuard.ts: central differences over the whole map.
const detection = realDetection();
const { width: W, height: H } = detection.original;
const fw = Math.hypot((L[454].x - L[234].x) * W, (L[454].y - L[234].y) * H);
const topo = topologyOf();

/** A second front face (landmarks only): its lips leave the least room above them, so it is the one that folds first. The mask is the first face's, which the lip keys do not read. */
const second = JSON.parse(readFileSync(new URL("./fixtures/retouch-face-landmarks-front-2.json", import.meta.url), "utf8")) as { width: number; height: number; points: [number, number][] };
const secondDetection: DetectionResult = { ...detection, original: { width: second.width, height: second.height }, input: { width: second.width, height: second.height }, faces: [second.points.map(([x, y]) => ({ x, y, z: 0 }))] };

function warp(key: FaceKey, value: number, source: DetectionResult = detection) {
  const map = composeWarp(DEFAULT_BODY, withFaceValue(DEFAULT_FACE, key, value), source);
  assert.ok(map, `${key} ${value} drew nothing`);
  return map;
}

function minJacobian({ data, width, height }: { data: Float32Array; width: number; height: number }): number {
  const at = (x: number, y: number, axis: number) => data[(y * width + x) * 2 + axis];
  let lowest = Infinity;
  for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
    const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * width / 2, xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * height / 2;
    const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * width / 2, yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * height / 2;
    lowest = Math.min(lowest, xx * yy - xy * yx);
  }
  return lowest;
}

type Map = ReturnType<typeof warp>;
const moved = (map: Map, index: number, points = detection.faces![0]) => {
  const p = forwardLandmark(points[index], map);
  return { x: p.x * W, y: p.y * H };
};

describe("lipMShape", () => {
  // Landmarks 37 and 267 are the bow's peaks and 0 is the dip between them; y grows downward.
  const bow = (map: Map) => ((moved(map, 37).y + moved(map, 267).y) / 2 - moved(map, 0).y - ((L[37].y + L[267].y) / 2 - L[0].y) * H) / fw;

  it("+100 deepens the M (the peaks rise against the dip) and -100 flattens it", () => {
    assert.ok(bow(warp("lipMShape", 100)) < -0.006, `+100 moved the peaks ${bow(warp("lipMShape", 100)).toFixed(4)} fw against the dip`);
    assert.ok(bow(warp("lipMShape", -100)) > 0.006, `-100 moved the peaks ${bow(warp("lipMShape", -100)).toFixed(4)} fw against the dip`);
  });

  it("stays above the 0.3 Jacobian bar at both ends without the fold guard easing the slider", () => {
    for (const source of [detection, secondDetection]) for (const value of [-100, 100]) {
      const map = warp("lipMShape", value, source);
      assert.ok(minJacobian(map) >= 0.3, `${value}: min J ${minJacobian(map).toFixed(3)}`);
      assert.deepEqual(map.faceRelax, {}, `${value}: the fold guard eased the face edit`);
    }
  });
});

describe("eyeBalance", () => {
  const eyeCentre = (points: readonly { x: number; y: number }[], ring: readonly number[]) =>
    ({ x: ring.reduce((s, i) => s + points[i].x, 0) / ring.length, y: ring.reduce((s, i) => s + points[i].y, 0) / ring.length });
  /** The photo's right eye (the person's left, ring 1) drawn 12% smaller about its centre, so there is a real size gap to close. */
  function smallerEye(): DetectionResult {
    const points = detection.faces![0].map((p) => ({ ...p }));
    const c = eyeCentre(points, topo.eyeRing[1]);
    for (const i of topo.eyeRing[1]) points[i] = { ...points[i], x: c.x + (points[i].x - c.x) * 0.88, y: c.y + (points[i].y - c.y) * 0.88 };
    return { ...detection, faces: [points] };
  }
  const small = smallerEye();
  const points = small.faces![0];
  const span = (map: Map | null, s: 0 | 1) => {
    const at = (i: number) => map ? moved(map, i, points) : { x: points[i].x * W, y: points[i].y * H };
    const a = at(topo.eyeOuter[s]), b = at(topo.eyeInner[s]);
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const opening = (map: Map | null) => {
    const at = (i: number) => map ? moved(map, i, points) : { x: points[i].x * W, y: points[i].y * H };
    return Math.hypot(at(386).x - at(374).x, at(386).y - at(374).y);
  };

  it("+100 closes most of the width gap to the larger eye and leaves the larger eye alone", () => {
    const map = warp("eyeBalance", 100, small);
    const big = span(null, 0), gap = big - span(null, 1);
    // The fixture's synthetic mask shaves the outer corner, so the gap does not close completely here; on three real photos it closes to 98-99%.
    assert.ok((span(map, 1) - span(null, 1)) / gap >= 0.7, `small eye ${span(map, 1).toFixed(1)}px of ${big.toFixed(1)}px, from ${span(null, 1).toFixed(1)}px`);
    assert.ok(span(map, 1) <= big, "the smaller eye overshot");
    assert.ok(Math.abs(span(map, 0) - big) < 0.5, "the larger eye changed");
  });

  it("grows the whole eye by one factor, so the eye keeps its shape", () => {
    const map = warp("eyeBalance", 100, small);
    const widthGrowth = span(map, 1) / span(null, 1), openingGrowth = opening(map) / opening(null);
    assert.ok(Math.abs(widthGrowth / openingGrowth - 1) < 0.05, `width x${widthGrowth.toFixed(3)}, opening x${openingGrowth.toFixed(3)}`);
  });

  it("is monotone in the slider and does not fold", () => {
    const half = span(warp("eyeBalance", 50, small), 1), full = span(warp("eyeBalance", 100, small), 1);
    assert.ok(span(null, 1) < half && half < full, `${span(null, 1).toFixed(1)} < ${half.toFixed(1)} < ${full.toFixed(1)}`);
    assert.ok(minJacobian(warp("eyeBalance", 100, small)) >= 0.3);
  });
});
