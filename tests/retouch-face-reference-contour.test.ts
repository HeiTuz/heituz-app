import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceLink, withFaceValue, type FaceAdjustment, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { CONTOUR_COUNT, contourBands, faceContour, resample } from "../ui/src/lib/retouch/face/referenceContour.ts";
import { REFERENCE_CONTOUR_KEYS } from "../ui/src/lib/retouch/face/referenceContourRule.ts";
import { MAP_SIZE, minJacobian, realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const neutral = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

function motion(map: ReturnType<typeof render>, index: number): number {
  const p = realLandmarks[index];
  const x = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(p.x * MAP_SIZE - .5)));
  const y = Math.max(0, Math.min(MAP_SIZE - 1, Math.round(p.y * MAP_SIZE - .5)));
  const at = (y * MAP_SIZE + x) * 2;
  return Math.hypot((map.data[at] - neutral.data[at]) * detection.original.width, (map.data[at + 1] - neutral.data[at + 1]) * detection.original.height);
}

it("resamples a polyline evenly by arc length and keeps both ends", () => {
  const out = resample([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }], 5);
  assert.deepEqual(out[0], { x: 0, y: 0 });
  assert.deepEqual(out[4], { x: 10, y: 30 });
  assert.deepEqual(out.slice(1, 4), [{ x: 10, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 20 }]);
});

it("builds 56 contour points from the photo-left temple through the chin with outward normals and three bands", () => {
  const contour = faceContour(realLandmarks, detection.original.width, detection.original.height);
  assert.ok(contour);
  assert.equal(contour.points.length, CONTOUR_COUNT);
  assert.ok(contour.points[0].x < contour.points[CONTOUR_COUNT - 1].x);
  const lowest = contour.points.reduce((best, p, i) => (p.y > contour.points[best].y ? i : best), 0);
  assert.ok(Math.abs(lowest - (CONTOUR_COUNT - 1) / 2) <= 3, "the chin sits in the middle of the path");
  contour.points.forEach((p, i) => {
    const n = contour.normals[i];
    assert.ok((p.x - contour.anchor.x) * n.x + (p.y - contour.anchor.y) * n.y > 0, "normal " + i + " points inward");
  });
  const bands = contourBands(contour);
  assert.equal(bands.length, 3);
  for (let i = 0; i < CONTOUR_COUNT; i += 1) {
    const reach = (p: { x: number; y: number }) => Math.hypot(p.x - contour.anchor.x, p.y - contour.anchor.y);
    assert.ok(reach(contour.points[i]) < reach(bands[0][i]) && reach(bands[0][i]) < reach(bands[1][i]) && reach(bands[1][i]) < reach(bands[2][i]));
  }
});

it("keeps a saved recipe without contourVersion on its handles and round-trips the new field", () => {
  const legacy = normalizeFace({ values: { cheekbone: 50 } });
  assert.equal(legacy.contourVersion, undefined);
  const current = withFaceValue(DEFAULT_FACE, "cheekbone", 50);
  assert.equal(current.contourVersion, 5);
  assert.notDeepEqual(render(legacy).data, render(current).data);
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(current))), current);
});

it("leaves the eyes and brows in place for every contour key and moves the mouth only where the reference does", () => {
  for (const key of REFERENCE_CONTOUR_KEYS) {
    for (const value of [-100, 100]) {
      const map = render(withFaceValue(DEFAULT_FACE, key, value));
      for (const index of [33, 133, 263, 362, 105, 334]) assert.ok(motion(map, index) < 0.05, `${key} ${value} moved ${index}`);
      assert.ok(minJacobian(map) > 0.2, `${key} ${value} folds`);
    }
  }
  assert.ok(motion(render(withFaceValue(DEFAULT_FACE, "cheekbone", 100)), 13) < 0.05);
  assert.ok(motion(render(withFaceValue(DEFAULT_FACE, "philtrum", 100)), 13) > 1);
});

it("draws the chin taper -100 end with the rule only from contourVersion 2 and keeps its handle on the + end", () => {
  const at = (value: number, version: 1 | 2 | undefined) => {
    const face: FaceAdjustment = { ...withFaceValue(DEFAULT_FACE, "chinTaper", value) };
    delete face.rigidFeatureVersion;
    if (version) face.contourVersion = version; else delete face.contourVersion;
    return render(face).data;
  };
  assert.deepEqual(at(-60, 1), at(-60, undefined), "a contourVersion 1 recipe keeps the chin taper handle");
  assert.notDeepEqual(at(-60, 2), at(-60, 1), "contourVersion 2 draws -60 with the rule");
  assert.deepEqual(at(60, 2), at(60, 1), "the + end keeps its handle: the reference +100 moves nothing");
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify({ ...DEFAULT_FACE, contourVersion: 1 }))).contourVersion, 1);
});

it("bends the jaw and face width sliders from contourVersion 3 and keeps their ends and older recipes", () => {
  const at = (key: FaceKey, value: number, version: 2 | 3) => render({ ...withFaceValue(DEFAULT_FACE, key, value), contourVersion: version });
  for (const key of ["jaw", "faceWidth"] as const) {
    for (const end of [-100, 100]) assert.deepEqual(at(key, end, 3).data, at(key, end, 2).data, `${key} ${end} keeps its fitted end`);
    for (const mid of [-50, 50]) {
      const newMap = at(key, mid, 3), oldMap = at(key, mid, 2);
      const bent = motion(newMap, 172) + motion(newMap, 397);
      const linear = motion(oldMap, 172) + motion(oldMap, 397);
      const widens = (key === "faceWidth") === (mid > 0);
      assert.ok(bent > 0 && (!widens || bent < linear * 0.75), `${key} ${mid}: ${bent} against ${linear}`);
      assert.ok(minJacobian(newMap) > 0.2, `${key} ${mid} folds`);
      assert.deepEqual(render(normalizeFace(JSON.parse(JSON.stringify({ ...withFaceValue(DEFAULT_FACE, key, mid), contourVersion: 2 })))).data,
        oldMap.data, "saved version 2 pixels are preserved");
    }
  }
  assert.deepEqual(at("cheekbone", 50, 3).data, at("cheekbone", 50, 2).data, "keys without a measured response stay linear");
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify({ ...DEFAULT_FACE, contourVersion: 2 }))).contourVersion, 2);
});

it("slimming ends respond linearly at the reference strength without folding", () => {
  const slim = [["faceWidth", -1], ["jaw", 1]] as const;
  for (const [key, dir] of slim) {
    const at = (v: number) => render(withFaceValue(DEFAULT_FACE, key, v * dir));
    const full = motion(at(100), 172) + motion(at(100), 397), part = motion(at(30), 172) + motion(at(30), 397);
    assert.ok(part >= full * 0.25, `${key} 30: ${part} against ${full}`);
  }
  for (const [key, value] of [["faceWidth", -100], ["jaw", 100], ["jawlineLength", -100]] as const) {
    assert.ok(minJacobian(render(withFaceValue(DEFAULT_FACE, key, value))) >= 0.45, `${key} ${value} folds`);
  }
});

it("slimming minus ends keep their motion and the +100 ends keep their area", () => {
  const sum = (key: FaceKey, indices: number[]) => { const map = render(withFaceValue(DEFAULT_FACE, key, -100)); return { m: indices.reduce((a, i) => a + motion(map, i), 0), j: minJacobian(map) }; };
  const rows = [["faceWidth", [172, 397], 27], ["jawlineLength", [172, 397, 150, 379], 52], ["temple", [127, 356, 162, 389], 28]] as const;
  for (const [key, indices, floor] of rows) {
    const { m, j } = sum(key, [...indices]);
    assert.ok(m >= floor, `${key} -100 moves ${m}`);
    assert.ok(j >= 0.4, `${key} -100 J ${j}`);
  }
  for (const [key, floor] of [["temple", 0.43], ["chinLength", 0.38]] as const) {
    const j = minJacobian(render(withFaceValue(DEFAULT_FACE, key, 100)));
    assert.ok(j >= floor, `${key} +100 J ${j}`);
  }
});

it("the three slimming keys together keep the cheek edge unfolded", () => {
  const face = withFaceValue(withFaceValue(withFaceValue(DEFAULT_FACE, "faceWidth", -100), "jaw", 100), "jawlineLength", -100);
  assert.ok(minJacobian(render(face)) >= 0.4);
});

it("temple contourVersion 4 restores the temple field the reference moves while the eyes and brows stay still", () => {
  for (const value of [-100, 100]) {
    const v3 = render({ ...withFaceValue(DEFAULT_FACE, "temple", value), contourVersion: 3 });
    const v4 = render(withFaceValue(DEFAULT_FACE, "temple", value));
    assert.notDeepEqual(v4.data, v3.data, "v4 draws temple differently from v3");
    for (const index of [33, 133, 263, 362, 105, 334, 70, 300]) {
      assert.ok(motion(v4, index) < 0.05, `temple ${value} v4 moved eye ${index}`);
    }
    assert.ok(minJacobian(v4) > 0.2, `temple ${value} v4 folds`);
  }
});

it("keeps the face steady and fold-free when temple v4 is mixed with every other contour key at either end", () => {
  for (const value of [-100, 100]) {
    const face = REFERENCE_CONTOUR_KEYS.reduce((acc, key) => withFaceValue(acc, key, value), DEFAULT_FACE);
    const map = render(face);
    for (const index of [33, 133, 263, 362, 105, 334]) assert.ok(motion(map, index) < 0.05, `mixed ${value} moved ${index}`);
    assert.ok(minJacobian(map) > 0.2, `mixed ${value} folds`);
  }
});

it("moves a contourVersion 3 recipe to 4 only when temple is edited and keeps older versions as saved", () => {
  const saved = { ...withFaceValue(DEFAULT_FACE, "cheekbone", 40), contourVersion: 3 as const };
  assert.equal(withFaceValue(saved, "jaw", 20).contourVersion, 3);
  const edited = withFaceValue(saved, "temple", 30);
  assert.equal(edited.contourVersion, 4);
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(edited))), edited);
  assert.equal(withFaceValue({ ...DEFAULT_FACE, contourVersion: 2 }, "temple", 30).contourVersion, 2);
});

it("draws faceLift as one even contour move from contourVersion 5 and leaves version 4 recipes on the handle", () => {
  const v4 = { ...DEFAULT_FACE, contourVersion: 4 as const };
  assert.equal(withFaceValue(v4, "faceLift", 50).contourVersion, 5);
  assert.equal(withFaceValue({ ...DEFAULT_FACE, contourVersion: 3 }, "faceLift", 50).contourVersion, 3);
  assert.equal(withFaceValue(v4, "jaw", 50).contourVersion, 4);
  for (const value of [-100, 100]) {
    const saved = render({ ...withFaceValue(DEFAULT_FACE, "faceLift", value), contourVersion: 4 });
    const map = render(withFaceValue(DEFAULT_FACE, "faceLift", value));
    assert.notDeepEqual(map.data, saved.data, `faceLift ${value} v5 draws with the rule`);
    // Temple to jaw rises without a dip: the lower jaw moves more than the temple, the jaw angle no less than the cheek.
    for (const [temple, cheek, angle, jaw] of [[127, 234, 172, 150], [356, 454, 397, 379]]) {
      assert.ok(motion(map, temple) < motion(map, cheek) && motion(map, cheek) < motion(map, angle) && motion(map, jaw) > motion(map, cheek), `faceLift ${value} contour ${temple}..${jaw}`);
    }
    // The chin goes with the jawline at both ends instead of staying put under a slimmer jaw (a V line).
    assert.ok(motion(map, 152) > 0.5 * motion(map, 136), `faceLift ${value} chin ${motion(map, 152)} against jaw angle ${motion(map, 136)}`);
    for (const index of [33, 133, 263, 362, 105, 334]) assert.ok(motion(map, index) < 0.05, `faceLift ${value} moved ${index}`);
    assert.ok(minJacobian(map) >= 0.4, `faceLift ${value} folds`);
  }
  let one = withFaceLink(DEFAULT_FACE, "faceLift", false);
  one = withFaceValue(one, "faceLift", 100, "right");
  const side = render(one);
  assert.ok(motion(side, 397) < 0.2 * motion(side, 172), "the person's right slider leaves the photo-right jaw");
});
