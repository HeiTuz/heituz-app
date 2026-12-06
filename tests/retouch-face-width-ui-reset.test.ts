import assert from "node:assert/strict";
import { it } from "node:test";
import { faceWidthReference, normalizeFace, resetFaceKeys, withFaceLink, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";

it("the face group reset clears its retained width frame without changing other adjustments", () => {
  const old = withFaceLink(normalizeFace({ faceWidthVersion: 3, values: { faceWidth: 50, eyeSize: 20 } }), "faceWidth", false);
  const mixed = withFaceValue(old, "faceWidth", 40, "left");
  assert.ok(mixed.faceWidthBaseline);
  const cleared = resetFaceKeys(mixed, ["faceWidth"]);
  assert.equal(cleared.values.faceWidth, 0);
  assert.equal(cleared.right.faceWidth, undefined);
  assert.equal(cleared.unlinked.includes("faceWidth"), false);
  assert.equal("faceWidthBaseline" in cleared, false);
  assert.equal(faceWidthReference(cleared), null);
  assert.equal(cleared.values.eyeSize, 20);
  assert.equal(mixed.values.faceWidth, 40);
  assert.ok(mixed.faceWidthBaseline);
});
