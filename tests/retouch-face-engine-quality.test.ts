import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { faceRange } from "../ui/src/lib/retouch/faceKeys.ts";
import { R7_FACE_KEYS as FACE_SUPPORTED_KEYS } from "./_retouchFaceRealFixture.ts";
import { backgroundShift, minJacobian, outsideHandleShift, realDetection, realHandles, realMap } from "./_retouchFaceRealFixture.ts";

/** Legacy contour keys already leave about 2.2 map cells on confident background in this fixture; no key may exceed that by much. */
const BACKGROUND_CELLS = 2.6;
/**
 * The product budget is 40 ms per 512² map (measured alone: about 30 ms at most, faceSize). Inside the full suite dozens of test
 * processes share the CPU and wall-clock time reached 282 ms, so the guard measures this process's CPU time (which a busy machine
 * does not stretch) and only catches an order-of-magnitude regression.
 */
const TIME_LIMIT_MS = 250;

const detection = realDetection();
const ends = (key: (typeof FACE_SUPPORTED_KEYS)[number]) => {
  const { min, max } = faceRange(key);
  return min < 0 ? [max, min] : [max];
};

describe("R7 face keys on a real landmark set", () => {
  for (const key of FACE_SUPPORTED_KEYS) {
    it(key + " keeps a safe Jacobian, stays inside its handles, spares the background and computes quickly", () => {
      for (const value of ends(key)) {
        const values = { [key]: value };
        const map = realMap(values, detection);
        const handles = realHandles(values, detection);
        const jacobian = minJacobian(map);
        assert.ok(jacobian > 0.2, key + " " + value + " Jacobian " + jacobian.toFixed(3));
        assert.ok(outsideHandleShift(map, handles) < 1e-3, key + " " + value + " moved a cell outside its handles");
        assert.ok(backgroundShift(map, detection.segmentation!) < BACKGROUND_CELLS, key + " " + value + " background shift");
        const times = [0, 1, 2].map(() => {
          const start = process.cpuUsage();
          realMap(values, detection);
          const used = process.cpuUsage(start);
          return (used.user + used.system) / 1000;
        });
        assert.ok(Math.min(...times) < TIME_LIMIT_MS, key + " " + value + " took " + Math.min(...times).toFixed(1) + " ms");
      }
    });
  }

  it("keeps the Jacobian above 0.2 with every supported key at its maximum and at its minimum together", () => {
    for (const end of ["max", "min"] as const) {
      const values = Object.fromEntries(FACE_SUPPORTED_KEYS.map((key) => {
        const { min, max } = faceRange(key);
        return [key, end === "max" || min === 0 ? max : min];
      }));
      const map = realMap(values, detection);
      const jacobian = minJacobian(map);
      assert.ok(jacobian > 0.2, end + " Jacobian " + jacobian.toFixed(3));
      assert.ok(backgroundShift(map, detection.segmentation!) < BACKGROUND_CELLS * 2, end + " background shift");
    }
  });
});
