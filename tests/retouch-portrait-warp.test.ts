import { test } from "node:test";
import assert from "node:assert/strict";
import type { Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { createFaceCtx, type FaceCtx } from "../ui/src/lib/retouch/face/context.ts";
import { composeHandles, type Handle } from "../ui/src/lib/retouch/face/handle.ts";
import { PORTRAIT_BUILDERS } from "../ui/src/lib/retouch/face/portrait.ts";
import { realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const KEYS = ["neckLeft", "neckRight", "doubleChin", "cheekPlump", "foreheadPlump", "headZoom"] as const;
type Key = (typeof KEYS)[number];
const detection = realDetection();
const { width: W, height: H } = detection.original;
const base = createFaceCtx(realLandmarks, detection) as FaceCtx;
const chin = realLandmarks[152];

function poseWith(patch: Record<number, Partial<Landmark>> = {}): Landmark[] {
  const pose: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  pose[11] = { x: base.cx + 1.1 * base.fw / W, y: chin.y + 0.9 * base.fw / H, z: 0, visibility: 1 };
  pose[12] = { x: base.cx - 1.1 * base.fw / W, y: chin.y + 0.9 * base.fw / H, z: 0, visibility: 1 };
  for (const [index, value] of Object.entries(patch)) pose[Number(index)] = { ...pose[Number(index)], ...value };
  return pose;
}

const withPose = (pose: Landmark[] | null): FaceCtx => ({ ...base, pose, segmentation: null });
const build = (key: Key, value: number, ctx: FaceCtx = withPose(poseWith())): Handle[] =>
  PORTRAIT_BUILDERS[key]?.(ctx, { left: value / 100, right: value / 100 }) ?? [];
const ALL_MAX: Record<Key, number> = { neckLeft: 100, neckRight: 100, doubleChin: 100, cheekPlump: 100, foreheadPlump: 100, headZoom: 100 };
const ALL_MIN: Record<Key, number> = { neckLeft: -100, neckRight: -100, doubleChin: 0, cheekPlump: 0, foreheadPlump: 0, headZoom: -100 };
const buildAll = (values: Record<Key, number>) => KEYS.flatMap((key) => build(key, values[key]));
const moved = (handles: readonly Handle[], x: number, y: number) => {
  const [sx, sy] = composeHandles(x, y, handles);
  return Math.hypot((sx - x) * W, (sy - y) * H);
};
const px = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * W, (a.y - b.y) * H);

test("PORTRAIT_BUILDERS provides exactly the six R11 warp keys", () => {
  assert.deepEqual(Object.keys(PORTRAIT_BUILDERS).sort(), [...KEYS].sort());
});

test("neck builders are disabled without a pose, with a hidden shoulder, or when the shoulder is too close to the chin", () => {
  for (const key of ["neckLeft", "neckRight"] as const) {
    assert.deepEqual(build(key, 100, withPose(null)), []);
    assert.deepEqual(build(key, 100, withPose(poseWith({ 11: { visibility: 0.4 }, 12: { visibility: 0.4 } }))), []);
    assert.deepEqual(build(key, 100, withPose(poseWith({ 11: { y: chin.y }, 12: { y: chin.y } }))), []);
    assert.deepEqual(build(key, 0), []);
  }
});

test("neck + moves the edge outward on its own side, - inward, and the other side stays still", () => {
  for (const [key, side] of [["neckLeft", 1], ["neckRight", -1]] as const) {
    for (const sign of [1, -1]) {
      const handles = build(key, 100 * sign);
      assert.equal(handles.length, 1);
      const [h] = handles;
      assert.equal(h.maskKind, "skin");
      assert.equal(h.confidence, 1);
      const [sx] = composeHandles(h.x, h.y, handles);
      const outward = (h.x - sx) * W * side * sign;
      assert.ok(outward > 2, key + " " + sign + ": content moves " + outward + "px outward");
      const otherSide = { x: 2 * base.cx - h.x, y: h.y };
      assert.ok(moved(handles, otherSide.x, otherSide.y) < 1e-6, key + " moved the opposite side");
    }
  }
});

test("neck handles stay clear of the shoulders, the face above the chin line and the head landmarks", () => {
  const pose = poseWith();
  const handles = buildAll({ ...ALL_MAX, doubleChin: 0, cheekPlump: 0, foreheadPlump: 0, headZoom: 0 });
  for (const index of [11, 12]) assert.ok(moved(handles, pose[index].x, pose[index].y) < 1e-6, "shoulder " + index);
  for (const index of [152, 172, 397, 136, 365, 234, 454, 1, 10, 33, 263, 61, 291]) {
    const p = realLandmarks[index];
    assert.ok(moved(handles, p.x, p.y) < 0.05, "landmark " + index + " moved");
  }
});

test("a wrist next to the neck or chin handle takes its confidence to 0 and the content stays", () => {
  const [anchor] = build("neckLeft", 100);
  const near = withPose(poseWith({ 15: { x: anchor.x, y: anchor.y, visibility: 1 } }));
  const neck = build("neckLeft", 100, near);
  assert.equal(neck[0].confidence, 0);
  assert.ok(moved(neck, neck[0].x, neck[0].y) < 1e-9);
  const chinHandles = build("doubleChin", 100, withPose(poseWith({ 16: { x: chin.x, y: chin.y + 0.15 * base.fw / H, visibility: 1 } })));
  assert.ok(chinHandles.every((h) => h.confidence === 0));
  assert.ok(build("doubleChin", 100).every((h) => h.confidence === 1 && h.maskKind === "skin"));
});

test("double chin pulls the skin under the chin up and leaves the chin line and face fixed", () => {
  const handles = build("doubleChin", 100);
  const under = { x: chin.x, y: chin.y + 0.17 * base.fw / H };
  const [, sy] = composeHandles(under.x, under.y, handles);
  assert.ok((sy - under.y) * H > 2, "content under the chin did not move up");
  for (const index of [152, 172, 397, 234, 454, 1, 61, 291]) {
    const p = realLandmarks[index];
    assert.ok(moved(handles, p.x, p.y) < 0.05, "landmark " + index + " moved");
  }
});

const VOLUME: [Key, number[]][] = [["cheekPlump", [205, 425]], ["foreheadPlump", [-1]]];
for (const [key, centres] of VOLUME) test(key + " enlarges content around its centre and keeps eyes, brows, mouth fixed", () => {
  const handles = build(key, 100);
  assert.equal(handles.length, centres.length);
  for (const h of handles) {
    const centre = { x: h.x, y: h.y };
    const changes = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([ax, ay]) => {
      const probe = { x: h.x + 0.5 * ax * h.rx, y: h.y + 0.5 * ay * h.ry };
      const [sx, sy] = composeHandles(probe.x, probe.y, handles);
      return px(probe, centre) - px({ x: sx, y: sy }, centre);
    });
    assert.ok(changes.every((c) => c > -0.05) && Math.max(...changes) > 0.3, key + " does not enlarge: " + changes.join(","));
  }
  for (const index of [33, 133, 263, 362, 105, 334, 61, 291, 13, 14, 1]) {
    const p = realLandmarks[index];
    assert.ok(moved(handles, p.x, p.y) < 0.35, key + " moved protected landmark " + index + " by " + moved(handles, p.x, p.y));
  }
  assert.ok(handles.every((h) => h.maskKind === undefined));
});

test("head zoom + enlarges the head about a point between forehead and chin, - shrinks it", () => {
  for (const sign of [1, -1]) {
    const handles = build("headZoom", 100 * sign);
    assert.equal(handles.length, 1);
    const [h] = handles;
    const probe = { x: h.x + 0.4 * h.rx, y: h.y - 0.3 * h.ry };
    const [sx, sy] = composeHandles(probe.x, probe.y, handles);
    const change = px(probe, h) - px({ x: sx, y: sy }, h);
    assert.ok(change * sign > 0.3, "sign " + sign + " changed distance by " + change);
  }
});

test("head zoom leaves the shoulders, the chin line and the neck below it fixed, and never reaches the shoulders", () => {
  const pose = poseWith();
  const handles = build("headZoom", 100);
  for (const index of [11, 12]) assert.ok(moved(handles, pose[index].x, pose[index].y) < 1e-6);
  for (const dv of [0, 0.1, 0.4]) assert.ok(moved(handles, chin.x, chin.y + dv * base.fw / H) < 0.05, "below chin " + dv);
  const close = poseWith({ 11: { x: base.cx + 0.45 * base.fw / W, y: chin.y + 0.2 * base.fw / H }, 12: { x: base.cx - 0.45 * base.fw / W, y: chin.y + 0.2 * base.fw / H } });
  const [zoom] = build("headZoom", 100, withPose(close));
  for (const index of [11, 12]) {
    const gap = Math.hypot((close[index].x - zoom.x) * W, (close[index].y - zoom.y) * H);
    assert.ok(zoom.rx * W <= 0.85 * gap + 1e-6, "radius reaches shoulder " + index);
    assert.ok(moved([zoom], close[index].x, close[index].y) < 1e-6);
  }
  const narrow = poseWith({ 11: { x: base.cx + 0.1 * base.fw / W, y: chin.y }, 12: { x: base.cx - 0.1 * base.fw / W, y: chin.y } });
  assert.deepEqual(build("headZoom", 100, withPose(narrow)), []);
  assert.ok(build("headZoom", 100, withPose(null)).length === 1);
});

test("nothing moves outside the handle ellipses (background value 0)", () => {
  const handles = buildAll(ALL_MAX);
  const inside = (x: number, y: number) => handles.some((h) => Math.hypot((x - h.x) / h.rx, (y - h.y) / h.ry) < 1.0005);
  for (let y = 0; y < 60; y += 1) for (let x = 0; x < 60; x += 1) {
    const gx = x / 59, gy = y / 59;
    if (!inside(gx, gy)) assert.ok(moved(handles, gx, gy) < 1e-6, "moved outside at " + gx + "," + gy);
  }
});

function minJacobian(handles: readonly Handle[]): number {
  const step = base.fw * 0.01;
  const field = (x: number, y: number) => {
    const [sx, sy] = composeHandles(x / W, y / H, handles);
    return [sx * W, sy * H];
  };
  const xs = handles.map((h) => h.x * W), ys = handles.map((h) => h.y * H);
  const [x0, x1] = [Math.min(...xs) - base.fw, Math.max(...xs) + base.fw];
  const [y0, y1] = [Math.min(...ys) - base.fw, Math.max(...ys) + base.fw];
  let min = Infinity;
  for (let y = y0; y < y1; y += step * 2) for (let x = x0; x < x1; x += step * 2) {
    const [ax, ay] = field(x + step, y), [bx, by] = field(x - step, y);
    const [cx, cy] = field(x, y + step), [dx, dy] = field(x, y - step);
    min = Math.min(min, ((ax - bx) * (cy - dy) - (cx - dx) * (ay - by)) / (4 * step * step));
  }
  return min;
}

test("each key alone and all six together keep the Jacobian above 0.2 at both ends", () => {
  for (const key of KEYS) for (const value of [100, key === "neckLeft" || key === "neckRight" || key === "headZoom" ? -100 : 0]) {
    if (value === 0) continue;
    const min = minJacobian(build(key, value));
    assert.ok(min > 0.2, key + " " + value + " determinant " + min.toFixed(3));
  }
  for (const values of [ALL_MAX, ALL_MIN]) {
    const min = minJacobian(buildAll(values));
    assert.ok(min > 0.2, "combined determinant " + min.toFixed(3));
  }
});
