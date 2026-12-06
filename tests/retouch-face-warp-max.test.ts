import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { R7_FACE_KEYS as FACE_SUPPORTED_KEYS } from "./_retouchFaceRealFixture.ts";
import { faceRange } from "../ui/src/lib/retouch/faceKeys.ts";
import { allKeys, fakeFace, faceMap, handlesFor, MAP_SIZE, nearestHandleDistance, type Values } from "./_retouchFaceGridFixture.ts";

type Map2 = ReturnType<typeof faceMap>;
const N = MAP_SIZE;
const at = (map: Map2, ix: number, iy: number, axis: 0 | 1) => map.data[(iy * N + ix) * 2 + axis];
const cell = (i: number) => (i + 0.5) / N;

/** Displacement (source - output) at one map cell, in image-width units. */
function shift(map: Map2, ix: number, iy: number): number {
  return Math.hypot(at(map, ix, iy, 0) - cell(ix), at(map, ix, iy, 1) - cell(iy));
}

/** Determinant of the output -> source Jacobian by central differences; positive means no fold. */
function minJacobian(map: Map2): number {
  let min = Infinity;
  for (let y = 1; y < N - 1; y += 1) for (let x = 1; x < N - 1; x += 1) {
    const sxx = (at(map, x + 1, y, 0) - at(map, x - 1, y, 0)) * N / 2;
    const sxy = (at(map, x, y + 1, 0) - at(map, x, y - 1, 0)) * N / 2;
    const syx = (at(map, x + 1, y, 1) - at(map, x - 1, y, 1)) * N / 2;
    const syy = (at(map, x, y + 1, 1) - at(map, x, y - 1, 1)) * N / 2;
    min = Math.min(min, sxx * syy - sxy * syx);
  }
  return min;
}

type Case = [string, Values];
const MAX_CASES: Case[] = [
  ...FACE_SUPPORTED_KEYS.flatMap((key): Case[] => {
    const { min, max } = faceRange(key);
    return min < 0 ? [[key + " max", { [key]: max }], [key + " min", { [key]: min }]] : [[key + " max", { [key]: max }]];
  }),
  ["all max", allKeys("max")],
  ["all min", allKeys("min")],
];
/** Mask edge ramp in ellipse radii: whole frame, and a generous soft edge. */
const MASKS: Array<[string, number | null]> = [["face mask everywhere", null], ["soft mask edge", 1]];

/** One map cell and its shift. */
type Cell = readonly [x: number, y: number, moved: number];

/**
 * Cells, in scan order, whose shift is larger than every earlier one (cells for which `skip` holds are left out). For any limit, the
 * first scanned cell that fails `shift < limit` is one of these, so asserting over them reports the cell a full scan would.
 */
function risingCells(map: Map2, skip: (x: number, y: number) => boolean): Cell[] {
  const out: Cell[] = [];
  let top = -Infinity;
  for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) {
    if (skip(x, y)) continue;
    const moved = shift(map, x, y);
    if (moved <= top) continue;
    out.push([x, y, moved]);
    if (Number.isNaN(moved)) return out;
    top = moved;
  }
  return out;
}

interface Measure {
  minJacobian: number;
  /** Largest shift anywhere on the map. */
  peak: number;
  /** Rising cells farther than 1.0005 radii from every handle; only measured for the ramps in MASKS. */
  outside: Cell[] | null;
  /** Rising cells outside the 1.03 face ellipse. */
  background: Cell[];
}

const handleCache = new Map<number, ReturnType<typeof handlesFor>>();
function caseHandles(index: number) {
  const handles = handleCache.get(index) ?? handlesFor(MAX_CASES[index][1]);
  handleCache.set(index, handles);
  return handles;
}

/**
 * Everything the checks below read from one (case, ramp) map. The map is computed once, measured and dropped: 99 cases x 4 ramps of
 * 512x512 maps do not fit in memory, and the checks only need these numbers. A throw is not cached, so each test reports it itself.
 */
const measures = new Map<string, Measure>();
function measure(index: number, ramp: number | null): Measure {
  const id = index + "|" + ramp;
  const known = measures.get(id);
  if (known) return known;
  const map = faceMap(MAX_CASES[index][1], ramp);
  let peak = 0;
  for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) peak = Math.max(peak, shift(map, x, y));
  let outside: Cell[] | null = null;
  if (MASKS.some(([, masked]) => masked === ramp)) {
    const handles = caseHandles(index);
    outside = risingCells(map, (x, y) => nearestHandleDistance(handles, cell(x), cell(y)) < 1.0005);
  }
  const background = risingCells(map, (x, y) => Math.hypot((cell(x) - 0.5) / 0.2, (cell(y) - 0.46) / 0.28) < 1.03);
  const result: Measure = { minJacobian: minJacobian(map), peak, outside, background };
  measures.set(id, result);
  return result;
}

describe("R7 face warp at slider maximum, synthetic frame with a real landmark set", () => {
  for (const [label, ramp] of MASKS) {
    describe(label, () => {
      it("moves nothing outside the handle radius", () => {
        for (const [index, [name]] of MAX_CASES.entries()) {
          for (const [x, y, moved] of measure(index, ramp).outside!) {
            assert.ok(moved < 1e-6, name + " moved a cell outside every handle at " + x + "," + y);
          }
        }
      });

      it("keeps the Jacobian above 0.2, alone and with every key at once", () => {
        for (const [index, [name]] of MAX_CASES.entries()) {
          const min = measure(index, ramp).minJacobian;
          assert.ok(min > 0.2, name + " determinant minimum " + min.toFixed(3));
        }
      });
    });
  }

  it("changes something at maximum, so the checks above are not vacuous", () => {
    for (const [index, [name]] of MAX_CASES.entries()) {
      const peak = measure(index, null).peak;
      assert.ok(peak > 0.0005, name + " peak shift " + peak);
    }
  });

  it("stays above the Jacobian floor when the mask edge is sharp and crosses a handle", () => {
    for (const ramp of [0.15, 0.05]) for (const [index, [name]] of MAX_CASES.entries()) {
      const min = measure(index, ramp).minJacobian;
      assert.ok(min > 0.2, name + " ramp " + ramp + " determinant " + min.toFixed(3));
    }
  });

  it("keeps cells outside a sharp mask to a tenth of a map cell, so the background does not bend", () => {
    for (const [index, [name]] of MAX_CASES.entries()) {
      for (const [x, y, moved] of measure(index, 0.05).background) {
        assert.ok(moved < 2e-4, name + " moved a background cell at " + x + "," + y);
      }
    }
  });
});

describe("R4 jaw outline at slider maximum", () => {
  const face = fakeFace();
  const side = (indices: number[]) => indices.map((i) => [face[i].x, face[i].y] as const);
  const SIDES = [[side([172, 136, 150, 149]), 1], [side([397, 365, 379, 378]), -1]] as const;

  /** Inward x displacement (positive = toward the face centre) sampled along the polyline of one side's jaw landmarks. */
  function contour(map: Map2, line: ReadonlyArray<readonly [number, number]>, inwardSign: number): number[] {
    const steps = 36;
    const out: number[] = [];
    for (let k = 0; k <= steps; k += 1) {
      const t = (k / steps) * (line.length - 1);
      const i = Math.min(line.length - 2, Math.floor(t));
      const x = line[i][0] + (line[i + 1][0] - line[i][0]) * (t - i);
      const y = line[i][1] + (line[i + 1][1] - line[i][1]) * (t - i);
      const ix = Math.floor(x * N);
      const iy = Math.floor(y * N);
      out.push(inwardSign * -(at(map, ix, iy, 0) - cell(ix)));
    }
    return out;
  }

  for (const jaw of [100, -100]) for (const ramp of [null, 0.15]) {
    it("moves the lower jaw smoothly along its outline at jaw " + jaw + ", mask " + ramp, () => {
      const map = faceMap({ jaw }, ramp);
      for (const [line, sign] of SIDES) {
        const values = contour(map, line, sign * Math.sign(jaw));
        const peak = Math.max(...values);
        assert.ok(peak > 0.003, "peak " + peak);
        for (const v of values) assert.ok(v > 0, "sign flip along the jaw outline");
        for (let k = 1; k < values.length; k += 1) {
          assert.ok(Math.abs(values[k] - values[k - 1]) <= peak * 0.12, "step " + (values[k] - values[k - 1]) + " at " + k);
        }
      }
    });
  }
});

describe("R4 ring defect index", () => {
  /** Displacement along a row through the person's right eye, moving outward in units of handle radius. */
  function eyeProfile(): { radius: number; disp: number }[] {
    const face = fakeFace();
    const handle = handlesFor({ eyeSize: 100 }).find((h) => h.x < 0.5);
    assert.ok(handle);
    const map = faceMap({ eyeSize: 100 }, null);
    const iy = Math.floor(handle.y * N);
    const out: { radius: number; disp: number }[] = [];
    for (let ix = Math.floor((handle.x - handle.rx * 1.5) * N); ix <= Math.floor(handle.x * N); ix += 1) {
      out.push({ radius: (handle.x - cell(ix)) / handle.rx, disp: at(map, ix, iy, 0) - cell(ix) });
    }
    assert.ok(face.length === 478);
    return out;
  }

  /** Largest slope inside the rim band relative to the largest slope anywhere inside the handle. */
  function ringIndex(profile: { radius: number; disp: number }[]): number {
    let rim = 0;
    let inner = 0;
    for (let i = 1; i < profile.length; i += 1) {
      const slope = Math.abs(profile[i].disp - profile[i - 1].disp);
      const r = profile[i].radius;
      if (r > 0.97 && r < 1.03) rim = Math.max(rim, slope);
      if (r < 0.9) inner = Math.max(inner, slope);
    }
    return rim / inner;
  }

  it("has a flat rim: no displacement step and near-zero slope where the handle ends", () => {
    const profile = eyeProfile();
    const peak = Math.max(...profile.map((p) => Math.abs(p.disp)));
    assert.ok(peak > 0.0005);
    for (const p of profile) if (p.radius >= 1) assert.ok(Math.abs(p.disp) < 1e-6, "step at " + p.radius);
    assert.ok(ringIndex(profile) < 0.15, "ring index " + ringIndex(profile));
  });

  it("flags a hard linear falloff, so the index would catch a ring if the falloff regressed", () => {
    const hard = Array.from({ length: 151 }, (_, i) => i * 0.01).map((radius) => ({
      radius, disp: radius < 1 ? 0.01 * radius * (1 - radius) : 0,
    }));
    assert.ok(ringIndex(hard) > 0.3, "control ring index " + ringIndex(hard));
  });
});
