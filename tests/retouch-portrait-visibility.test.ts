import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PORTRAIT_BLEMISH_KEYS, PORTRAIT_EYE_KEYS, PORTRAIT_FACE_KEYS, PORTRAIT_FACE_SUBTABS, PORTRAIT_MAKEUP_KEYS, PORTRAIT_SKIN_KEYS } from "../ui/src/components/canvas-mode/retouch/portraitVisibleKeys";
import { FACE_SUPPORTED_KEYS } from "../ui/src/lib/retouch/supportedKeys";
import { SKIN_SUPPORTED_KEYS } from "../ui/src/lib/retouch/skinRecipe";
import { portraitPanelLabels } from "../ui/src/i18n/retouchPortraitPanel";
import { globalPanelLabels } from "../ui/src/i18n/retouchSidebar";
import { maskPanelLabels } from "../ui/src/i18n/retouchMaskPanel";

const root = process.cwd();
const read = (path: string) => readFileSync(root + "/" + path, "utf8");
const UI = "ui/src/components/canvas-mode/retouch";

test("the facial reshape tab follows the reference capture order and exposes engine-backed keys only", () => {
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[0].keys], [
    "faceLift", "temple", "cheekbone", "jaw", "faceSize", "vShape", "jawlineLength", "faceWidth", "chinTaper", "chinLength", "chinShape", "facePitch",
  ]);
  assert.deepEqual([...PORTRAIT_FACE_KEYS].sort(), [
    "browArch", "browDistance", "browPosition", "browThickness", "browTilt", "cheekPlump", "cheekbone", "chinLength", "chinShape", "chinTaper",
    "doubleChin", "eyeDistance", "eyeHeight", "eyeInner", "eyeOuter", "eyePosition", "eyeSize", "eyeTilt", "eyeWidth",
    "faceHighlight", "faceLift", "facePitch", "faceSize", "faceWidth", "foreheadHeight", "foreheadPlump", "foreheadWidth", "hairline", "jaw", "jawlineLength",
    "lowerSection", "middleSection", "mouthShift", "mouthSize", "mouthTilt", "mouthVertical", "mouthWidth",
    "noseBridge", "noseLength", "noseShift", "noseSize", "noseTip", "noseWidth",
    "philtrum", "temple", "vShape",
  ]);
  assert.deepEqual(PORTRAIT_FACE_SUBTABS.map((tab) => tab.id), ["shape", "ratio", "brows", "eyes", "nose", "mouth", "portrait"]);
  assert.deepEqual([...PORTRAIT_SKIN_KEYS], ["texture", "sharpness"]);
  assert.deepEqual([...PORTRAIT_BLEMISH_KEYS], ["shine"], "only the blemish key compared with the reference export");
  assert.deepEqual([...PORTRAIT_EYE_KEYS], ["eyeBrightness", "whitesCleanse"], "only the eye keys compared with the reference exports");
  assert.deepEqual([...PORTRAIT_MAKEUP_KEYS], ["lipMakeup"], "only the makeup key compared with the reference export");
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[1].keys], [
    "hairline", "foreheadHeight", "foreheadWidth", "philtrum", "middleSection", "lowerSection",
  ]);
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[2].keys], [
    "browThickness", "browDistance", "browTilt", "browArch", "browPosition",
  ], "the brows tab follows the reference eyebrow order");
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[3].keys], [
    "eyeSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition",
  ], "the eyes tab follows the reference eye order minus eyeball size");
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[4].keys], [
    "noseSize", "noseLength", "noseShift", "noseBridge", "noseWidth", "noseTip",
  ], "the nose tab follows the reference nose order as single sliders");
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[5].keys], [
    "mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "mouthTilt",
  ], "the mouth tab follows the reference mouth order for the five direction-checked rows");
  assert.deepEqual([...PORTRAIT_FACE_SUBTABS[6].keys], ["doubleChin", "cheekPlump", "foreheadPlump", "faceHighlight"], "the volume and light keys of the R11 panel");
  const keys = PORTRAIT_FACE_SUBTABS.flatMap((tab) => tab.keys);
  assert.equal(new Set(keys).size, keys.length, "subtabs must not repeat a key");
  assert.deepEqual([...keys].sort(), [...PORTRAIT_FACE_KEYS].sort());
});

test("the allowlist stays inside the engine support so no exposed control is a stub", () => {
  for (const key of PORTRAIT_FACE_KEYS) assert.ok(FACE_SUPPORTED_KEYS.has(key), key);
  for (const key of PORTRAIT_SKIN_KEYS) assert.ok(SKIN_SUPPORTED_KEYS.includes(key), key);
  for (const key of [...PORTRAIT_BLEMISH_KEYS, ...PORTRAIT_EYE_KEYS, ...PORTRAIT_MAKEUP_KEYS]) assert.ok(SKIN_SUPPORTED_KEYS.includes(key), key);
});

test("the panel and the face group render only the allowlisted controls", () => {
  const panel = read(UI + "/RetouchPortraitPanel.tsx");
  const faceGroup = read(UI + "/RetouchFaceShapeGroup.tsx");
  assert.match(panel, /PORTRAIT_SKIN_KEYS/);
  assert.match(faceGroup, /PORTRAIT_FACE_SUBTABS/);
  assert.doesNotMatch(panel + faceGroup, /RetouchSpotBrush|RetouchBodyControls|RetouchBrushControls/);
  assert.doesNotMatch(panel, /groupLiquify|tabBody|sgBlemish|sgTeeth|skinSpotBrush|bodyTorso|brushPush|poseFound|skinTeethClosed/);
  assert.doesNotMatch(faceGroup, /smile|teeth|neck|symmetry|volume/);
});

test("the body group draws the neck face keys and its own head size field, not the face key headZoom", () => {
  const group = read(UI + "/RetouchWaistGroup.tsx");
  assert.match(group, /BODY_FACE_KEYS: readonly FaceKey\[\] = \["neckLeft", "neckRight"\]/);
  assert.match(group, /BODY_FACE_KEYS\.map\(key => <RetouchFaceKeyRow/);
  assert.match(group, /label=\{t\("canvas\.retouch\.fkHeadZoom"\)\} value=\{headSize \* 100\}/);
  assert.match(group, /headSize: value \/ 100, headSizeFace: current\.face\.selected/, "the slider records which face owns the value");
  assert.match(group, /\(recipe\.body\.headSizeFace \?\? recipe\.face\.selected\) === recipe\.face\.selected/, "another face shows 0");
  assert.match(group, /headSize: 0, height: 0/, "the group reset clears it");
  assert.match(group, /OWNED_FACE_KEYS: readonly FaceKey\[\] = \[\.\.\.BODY_FACE_KEYS, "headZoom"\]/, "an old recipe's headZoom is owned by the group");
  assert.match(group, /OWNED_FACE_KEYS\.some\(key => recipe\.face\.values\[key\] !== 0 \|\| \(recipe\.face\.right\[key\] \?\? 0\) !== 0\)/, "active counts headZoom on both sides");
  assert.match(group, /resetFaceKeys\(current\.face, OWNED_FACE_KEYS\)/, "the group reset clears headZoom");
  for (const key of ["neckLeft", "neckRight"]) assert.ok(FACE_SUPPORTED_KEYS.has(key), key);
});

test("the portrait, global and local panels draw no coming-soon group or notice", () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"] as const) {
    assert.ok(!("notice" in portraitPanelLabels(locale)), `portrait notice gone (${locale})`);
    assert.deepEqual(Object.keys(globalPanelLabels(locale)), ["groups"], `global labels carry no pending/notice (${locale})`);
    const mask = maskPanelLabels(locale);
    assert.ok(!("pending" in mask) && !("notice" in mask), `local labels carry no pending/notice (${locale})`);
    assert.equal(mask.groups.length, 5, `local tab lists only the five implemented groups (${locale})`);
  }
  assert.doesNotMatch(read(UI + "/RetouchPortraitPanel.tsx"), /panel\.notice/);
  assert.doesNotMatch(read(UI + "/RetouchGlobalPanel.tsx"), /pending|\.notice/);
  assert.doesNotMatch(read(UI + "/RetouchLocalTab.tsx"), /panel\.pending|panel\.notice/);
});
