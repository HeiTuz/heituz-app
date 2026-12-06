import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, FACE_KEYS, FEATURE_V4_KEYS, faceRange, normalizeFace, withFaceValue, type FaceAdjustment, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { usesFeatureBlobs } from "../ui/src/lib/retouch/face/featureBlobs.ts";
import { REFERENCE_FEATURE_BLOBS, REFERENCE_FEATURE_BLOBS_V4 } from "../ui/src/lib/retouch/face/referenceFeatureBlobs.ts";
import { FACE_BLOB_SPECS, FACE_BLOB_SPECS_V4 } from "../ui/src/lib/retouch/face/featureBlobGeometry.ts";
import { MAP_SIZE, minJacobian, realDetection, realLandmarks } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const KEYS = Object.keys(REFERENCE_FEATURE_BLOBS) as FaceKey[];

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

// These blob paths stay for recipes saved before whole-feature moves.
const at = (key: FaceKey, value: number, version: 1 | 2 | 3 | 4) => {
  const { rigidFeatureVersion: _whole, ...face } = withFaceValue(DEFAULT_FACE, key, value);
  return { ...face, featureVersion: version };
};
const blobSince = (key: FaceKey): number => FACE_BLOB_SPECS[key]?.since ?? 2;
const EYES = [33, 133, 159, 145, 263, 362, 386, 374];
const BROWS = [46, 105, 107, 52, 276, 334, 336, 282];

function largestLandmarkMovePx(face: FaceAdjustment, indices: readonly number[]): number {
  const map = render(face);
  const neutral = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  return Math.max(...indices.map((index) => {
    const p = realLandmarks[index];
    const i = (Math.min(MAP_SIZE - 1, Math.floor(p.y * MAP_SIZE)) * MAP_SIZE + Math.min(MAP_SIZE - 1, Math.floor(p.x * MAP_SIZE))) * 2;
    return Math.hypot(map.data[i] - neutral.data[i], map.data[i + 1] - neutral.data[i + 1]) * MAP_SIZE;
  }));
}

it("draws the fitted keys with blobs only from their since version and round-trips the field", () => {
  for (const key of KEYS) {
    assert.equal(usesFeatureBlobs(at(key, 60, 1), key, 0.6), false, key);
    assert.equal(usesFeatureBlobs(at(key, 60, 2), key, 0.6), blobSince(key) <= 2 && !!REFERENCE_FEATURE_BLOBS[key]!.positive, key);
    if (blobSince(key) <= 2) assert.notDeepEqual(render(at(key, 60, 2)).data, render(at(key, 60, 1)).data, key + " uses the blobs");
    else assert.deepEqual(render(at(key, 60, 2)).data, render(at(key, 60, 1)).data, key + " stays on its handle below its since version");
  }
  const saved = at("browTilt", 40, 1);
  assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(saved))), saved);
  assert.equal(normalizeFace({ values: { browTilt: 40 } }).featureVersion, undefined);
});

it("never folds at either end of a fitted key", () => {
  for (const key of KEYS) for (const value of [-100, 100]) {
    const jacobian = minJacobian(render(at(key, value, 3)));
    assert.ok(jacobian > 0.2, `${key} ${value}: min Jacobian ${jacobian.toFixed(3)}`);
  }
  for (const key of [...KEYS, ...FEATURE_V4_KEYS]) for (const value of [-100, 100]) {
    const jacobian = minJacobian(render(at(key, value, 4)));
    assert.ok(jacobian > 0.2, `${key} ${value} version 4: min Jacobian ${jacobian.toFixed(3)}`);
  }
});

it("draws the version 4 keys with their new blobs only from version 4 and raises a recipe when one is edited", () => {
  assert.deepEqual([...FEATURE_V4_KEYS].sort(), Object.keys(FACE_BLOB_SPECS_V4).sort());
  for (const key of FEATURE_V4_KEYS) {
    assert.ok(REFERENCE_FEATURE_BLOBS_V4[key]?.negative && REFERENCE_FEATURE_BLOBS_V4[key]?.positive, key + " has both ends fitted");
    for (const value of [-100, -50, 50, 100]) {
      const before = at(key, value, 3), after = at(key, value, 4);
      assert.equal(usesFeatureBlobs(before, key, value / 100), !!REFERENCE_FEATURE_BLOBS[key], key + " version 3 keeps its old drawing");
      assert.equal(usesFeatureBlobs(after, key, value / 100), true, key);
      assert.notDeepEqual(render(after).data, render(before).data, `${key} ${value}`);
      assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(after))), after);
    }
    assert.equal(withFaceValue(at(key, 20, 3), key, 30).featureVersion, 4, key);
    assert.equal(withFaceValue(at(key, 20, 2), key, 30).featureVersion, 2, key + " keeps an older recipe's other keys as saved");
  }
  assert.equal(withFaceValue(at("eyeTilt", 20, 2), "eyeTilt", 30).featureVersion, 3);
  assert.equal(withFaceValue(at("eyeTilt", 20, 4), "eyeTilt", 30).featureVersion, 4, "editing eye tilt never lowers the version");
  assert.equal(withFaceValue(at("browTilt", 20, 2), "browTilt", 30).featureVersion, 2, "other keys keep the saved version");
});

it("adds eye-angle blobs only in version 3 while preserving saved version 2 maps", () => {
  for (const value of [-100, -50, 50, 100]) {
    const legacy = at("eyeTilt", value, 2), current = at("eyeTilt", value, 3);
    assert.equal(usesFeatureBlobs(legacy, "eyeTilt", value / 100), false);
    assert.equal(usesFeatureBlobs(current, "eyeTilt", value / 100), true);
    assert.notDeepEqual(render(current).data, render(legacy).data);
    assert.deepEqual(render(normalizeFace(JSON.parse(JSON.stringify(legacy)))).data, render(legacy).data);
    assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(current))), current);
  }
  const edited = withFaceValue(at("eyeTilt", 20, 2), "eyeTilt", 30);
  assert.equal(edited.featureVersion, 3);
  assert.equal(usesFeatureBlobs(edited, "eyeTilt", 0.3), true);
});

it("keeps the current-version combined face map unfolded at both extremes", () => {
  for (const bound of ["min", "max"] as const) {
    const face = FACE_KEYS.reduce((current, key) => withFaceValue(current, key, faceRange(key)[bound]), DEFAULT_FACE);
    const determinant = minJacobian(render(face));
    assert.ok(determinant > 0.2, `${bound}: current-version map folds at ${determinant}`);
  }
});

it("keeps the eyes still for the brow keys", () => {
  const eye = [33, 133, 159, 145, 263, 362, 386, 374];
  for (const key of ["browThickness", "browTilt", "browPosition", "browDistance"] as FaceKey[]) {
    const map = render(at(key, 100, 2));
    const neutral = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
    for (const index of eye) {
      const p = realLandmarks[index];
      const i = (Math.min(MAP_SIZE - 1, Math.floor(p.y * MAP_SIZE)) * MAP_SIZE + Math.min(MAP_SIZE - 1, Math.floor(p.x * MAP_SIZE))) * 2;
      const move = Math.hypot(map.data[i] - neutral.data[i], map.data[i + 1] - neutral.data[i + 1]) * MAP_SIZE;
      assert.ok(move < 0.5, `${key} moves eye landmark ${index} by ${move.toFixed(2)} map px`);
    }
  }
});

it("keeps the features the version 4 keys do not own still", () => {
  const still: Partial<Record<FaceKey, number[]>> = {
    eyeDistance: BROWS, eyePosition: BROWS, eyeHeight: BROWS, browArch: EYES, foreheadHeight: [...EYES, ...BROWS],
  };
  for (const key of FEATURE_V4_KEYS) for (const value of [-100, 100]) {
    const move = largestLandmarkMovePx(at(key, value, 4), still[key]!);
    assert.ok(move < 0.5, `${key} ${value} moves a protected landmark by ${move.toFixed(2)} map px`);
  }
});

const IRIS_CENTERS = [468, 473], IRIS_RINGS = [[469, 470, 471, 472], [474, 475, 476, 477]];

/** Source-position change per map cell of a face against the neutral map, in map cells. */
function shifts(face: FaceAdjustment) {
  const map = render(face), neutral = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  return (x: number, y: number) => {
    const i = (y * MAP_SIZE + x) * 2;
    return [(map.data[i] - neutral.data[i]) * MAP_SIZE, (map.data[i + 1] - neutral.data[i + 1]) * MAP_SIZE];
  };
}

it("keeps the iris rigid for eye height and eye width", () => {
  for (const key of ["eyeHeight", "eyeWidth"] as FaceKey[]) for (const value of [-100, 100]) {
    const shift = shifts(at(key, value, 4));
    IRIS_CENTERS.forEach((center, side) => {
      const c = realLandmarks[center];
      const r = IRIS_RINGS[side].reduce((s, i) => s + Math.hypot(realLandmarks[i].x - c.x, realLandmarks[i].y - c.y), 0) / 4 * MAP_SIZE;
      const cx = c.x * MAP_SIZE, cy = c.y * MAP_SIZE;
      for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y += 1) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x += 1) {
        if (Math.hypot(x - cx, y - cy) > r * 0.5) continue;
        const [dx, dy] = shift(x, y);
        assert.ok(Math.hypot(dx, dy) < 1e-3, `${key} ${value}: iris cell (${x},${y}) moves by ${Math.hypot(dx, dy)}`);
      }
    });
  }
});

it("still moves the eyelids for eye height and eye width", () => {
  const lids = [159, 145, 386, 374];
  for (const [key, floor] of [["eyeHeight", 0.8], ["eyeWidth", 0.05]] as const) for (const value of [-100, 100]) {
    const move = largestLandmarkMovePx(at(key, value, 4), lids);
    assert.ok(move >= floor, `${key} ${value} moves the lids by ${move.toFixed(2)} map px`);
  }
});

it("keeps brow thickness unfolded on its own and leaves eye height as it is alone when both are on", () => {
  const thick = at("browThickness", 100, 4), height = at("eyeHeight", 60, 4);
  assert.ok(minJacobian(render(thick)) >= 0.5, `brow thickness min Jacobian ${minJacobian(render(thick))}`);
  const alone = shifts(height), both = shifts({ ...withFaceValue(thick, "eyeHeight", 60), featureVersion: 4 });
  for (const p of EYES) {
    const x = Math.min(MAP_SIZE - 1, Math.floor(realLandmarks[p].x * MAP_SIZE)), y = Math.min(MAP_SIZE - 1, Math.floor(realLandmarks[p].y * MAP_SIZE));
    for (let oy = -4; oy <= 4; oy += 1) for (let ox = -4; ox <= 4; ox += 1) {
      const a = alone(x + ox, y + oy), b = both(x + ox, y + oy);
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3, `eye height changes near landmark ${p}`);
    }
  }
});
