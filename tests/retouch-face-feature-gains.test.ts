import assert from "node:assert/strict";
import { it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_FACE, normalizeFace, withFaceValue, type FaceAdjustment, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { REFERENCE_FEATURE_GAINS, featureInput } from "../ui/src/lib/retouch/face/referenceFeatureGains.ts";
import { MAP_SIZE, minJacobian, realDetection } from "./_retouchFaceRealFixture.ts";

const detection = realDetection();
const GAINED = Object.keys(REFERENCE_FEATURE_GAINS) as FaceKey[];

function render(face: FaceAdjustment) {
  const map = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE);
  applyFaceWarp(map.data, MAP_SIZE, MAP_SIZE, face, detection);
  return map;
}

it("scales the slider only when the recipe carries featureVersion 1 or later, per end", () => {
  const legacy = normalizeFace({ values: { noseWidth: 50 } });
  assert.equal(legacy.featureVersion, undefined);
  assert.equal(featureInput(legacy, "noseWidth", 0.5), 0.5);
  const current = withFaceValue(DEFAULT_FACE, "noseWidth", 50);
  assert.equal(current.featureVersion, 4);
  assert.equal(featureInput(current, "noseWidth", 0.5), 0.5 * REFERENCE_FEATURE_GAINS.noseWidth!.positive);
  assert.equal(featureInput(current, "noseWidth", -0.5), -0.5 * REFERENCE_FEATURE_GAINS.noseWidth!.negative);
  assert.equal(featureInput(current, "browTilt", 0.5), 0.5, "keys without a gain pass through");
});

it("keeps a saved recipe without featureVersion on its old strengths and round-trips the new field", () => {
  for (const key of GAINED) {
    const { rigidFeatureVersion: _whole, ...current } = withFaceValue(DEFAULT_FACE, key, 60);
    const legacy: FaceAdjustment = { ...current };
    delete legacy.featureVersion;
    assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(legacy))), legacy, key + " legacy round-trip");
    assert.deepEqual(normalizeFace(JSON.parse(JSON.stringify(current))), current, key + " current round-trip");
    const legacyData = render(legacy).data;
    assert.deepEqual(render(normalizeFace({ ...legacy })).data, legacyData, key + " legacy renders the same after loading");
    if (REFERENCE_FEATURE_GAINS[key]!.positive !== 1) assert.notDeepEqual(render(current).data, legacyData, key + " new recipe uses the gain");
  }
});

it("does not fold at either end of any gained key", () => {
  for (const key of GAINED) {
    for (const value of [-100, 100]) {
      const jacobian = minJacobian(render(withFaceValue(DEFAULT_FACE, key, value)));
      assert.ok(jacobian > 0.2, `${key} ${value}: min Jacobian ${jacobian.toFixed(3)}`);
    }
  }
});
