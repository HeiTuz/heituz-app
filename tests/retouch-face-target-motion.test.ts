import { test } from "node:test";
import assert from "node:assert/strict";
import { realDetection, realLandmarks, realMap } from "./_retouchFaceRealFixture.ts";
import { forwardLandmark } from "../ui/src/lib/retouch/landmarkWarp.ts";
import type { FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";

const { width, height } = realDetection().original;
const cases: { key: FaceKey; points: number[]; metric: "width" | "height" | "tilt"; minimum: number; direction: number; fixed: number[] }[] = [
  { key: "noseWidth", points: [129, 358], metric: "width", minimum: 20, direction: 1, fixed: [61, 291, 33, 263] },
  { key: "mouthWidth", points: [61, 291], metric: "width", minimum: 20, direction: 1, fixed: [1, 4, 33, 263] },
  { key: "smile", points: [61, 291], metric: "height", minimum: 10, direction: -1, fixed: [1, 4, 33, 263] },
  { key: "mouthTilt", points: [61, 291], metric: "tilt", minimum: 3.5, direction: -1, fixed: [1, 4, 33, 263] },
  { key: "noseSize", points: [129, 358], metric: "width", minimum: 6, direction: 1, fixed: [61, 291, 33, 263] },
  { key: "mouthSize", points: [61, 291], metric: "width", minimum: 2.5, direction: 1, fixed: [1, 4, 33, 263] },
  { key: "browPosition", points: [46, 105, 55, 52], metric: "height", minimum: 4, direction: -1, fixed: [159, 145, 386, 374] },
  { key: "eyePosition", points: [33, 133, 159, 145], metric: "height", minimum: 5, direction: -1, fixed: [105, 334, 70, 300] },
];

for (const entry of cases) for (const sign of [-1, 1]) {
  test(`${entry.key} ${sign * 100} preserves visible target motion and fixes neighboring features`, () => {
    const map = realMap({ [entry.key]: sign * 100 });
    const source = entry.points.map(index => realLandmarks[index]);
    const moved = source.map(point => forwardLandmark(point, map));
    const span = (points: typeof source) => Math.hypot((points[1].x - points[0].x) * width, (points[1].y - points[0].y) * height);
    const delta = moved.map((point, index) => (point.y - source[index].y) * height);
    const effect = entry.metric === "width" ? span(moved) - span(source)
      : entry.metric === "tilt" ? delta[0] - delta[1] : delta.reduce((sum, value) => sum + value, 0) / delta.length;
    assert.ok(effect * entry.direction * sign >= entry.minimum, `${entry.key}: ${effect}px is too weak or reversed`);
    for (const index of entry.fixed) {
      const point = realLandmarks[index], result = forwardLandmark(point, map);
      assert.ok(Math.hypot((result.x - point.x) * width, (result.y - point.y) * height) < 0.25, `unrelated landmark ${index} moved`);
    }
  });
}
