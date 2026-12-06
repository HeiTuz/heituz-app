import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as realFold from "../ui/src/lib/retouch/warpFold.ts";
import { FACE_KEYS } from "../ui/src/lib/retouch/faceKeys.ts";

// The manifest pins what the TypeScript engine produces today. If a warp change moves a hash, re-extract and record the difference.
// Cases on G3 photo detections need output/retouch-golden/detect files a clean checkout does not have, and cases a definition marks
// `runWarpOnly` are slow (plan 6.6): runWarp.mjs and extractWarp.mjs --check build those. This file rebuilds the quick ones, once.
// The fold guard is watched through a spy on warpFold.ts, which needs --experimental-test-module-mocks (npm test passes it).
const spying = typeof mock.module === "function";
const foldScales = new Map<string, number[]>();
let building: string | null = null;
if (spying) {
  // `exports` replaces the deprecated namedExports; @types/node 22 does not list it yet.
  const options = {
    exports: {
      foldFreeScale: (...args: Parameters<typeof realFold.foldFreeScale>) => {
        const scale = realFold.foldFreeScale(...args);
        if (building !== null) foldScales.get(building)!.push(scale);
        return scale;
      },
    },
  } as Parameters<typeof mock.module>[1];
  mock.module(pathToFileURL(fileURLToPath(new URL("../ui/src/lib/retouch/warpFold.ts", import.meta.url))).href, options);
}
const { BODY_LANES, buildCase, caseDefs, FORMAT } = await import("../scripts/retouch-golden/extractWarp.mjs");
const { expectedError } = await import("../scripts/retouch-golden/casesW1.mjs");
const { readManifest } = await import("../scripts/retouch-golden/warpManifest.mjs");
const manifest = readManifest(); // recipes expanded; a file of another format throws

let quickCases: any[] | null = null;
/** The quick body-lane cases (w1..w7), built once for every test that needs them (the fold scales of each are in foldScales). The face lanes have their own tests. */
function quick() {
  quickCases ??= caseDefs({ photos: false, quick: true, lanes: BODY_LANES }).map(({ def, lane }) => {
    building = def.id;
    foldScales.set(def.id, []);
    try { return buildCase(def, lane); } finally { building = null; }
  });
  return quickCases;
}

test("warp manifest matches the current TypeScript engine", () => {
  assert.equal(manifest.format, FORMAT);
  // every case definition is in the manifest, in order
  assert.deepEqual(manifest.cases.map((entry: any) => entry.id), caseDefs().map(({ def }) => def.id));
  const built = quick();
  assert.deepEqual(manifest.cases.filter((entry: any) => built.some((made) => made.id === entry.id)), built);
});

// Per lane, a few cases (plain, face, pose, boundary) built a second time and compared with the first build; extractWarp.mjs --check
// and runWarp.mjs build every case twice over.
const REBUILT = ["w1-legs-100", "w1-legs100-facehighlight-selected", "w2-all-100", "w2-torso-100-nodetect", "w3-100", "w3-neg050", "w4-all8-100", "w4-chest-100", "w4-span-just-over-2px", "w4-reject-thigh-version2", "w4-all8-nodetect", "w5-asym-mixed", "w5-round-tie", "w5-reject-waistleft"];
test("extracting twice gives the same cases", () => {
  const first = quick();
  const again = caseDefs({ photos: false, quick: true, lanes: BODY_LANES }).filter(({ def }) => REBUILT.includes(def.id)).map(({ def, lane }) => buildCase(def, lane));
  assert.equal(again.length, REBUILT.length);
  for (const made of again) assert.deepEqual(made, first.find((entry) => entry.id === made.id), made.id);
});

test("warp manifest covers maps, an empty recipe, tone-only face keys and rejections", () => {
  const byId = (id: string) => manifest.cases.find((entry) => entry.id === id);
  assert.equal(byId("w1-none").map, null);
  assert.equal(byId("w1-reject-legshin").expectError, -4);
  assert.equal(byId("w1-reject-keepheight").expectError, -4);
  assert.equal(byId("w1-legs-100").map.width, 256);
  // faceHighlight is tone only (plan 7.1): no refusal, and it changes nothing about the map.
  for (const id of ["w1-legs100-facehighlight-selected", "w1-legs100-facehighlight-other"]) {
    assert.equal(byId(id).expectError, undefined, id);
    assert.equal(byId(id).map.sha256, byId("w1-legs-100").map.sha256, id);
  }
  for (const id of ["w1-facehighlight-only", "w1-facehighlight-other-only"]) assert.equal(byId(id).map, null, id);
  // a face key is refused (-4) while the stage that draws it is not ported, and not after: the decision is expectedError's, the manifest records it
  for (const id of ["w1-legs-jaw-nodetect", "w1-split-face-width-nodetect", "w1-legs-other-eye-size-nodetect"]) assert.equal(byId(id).expectError ?? null, expectedError(byId(id).recipe), id);
});

test("w2 cases move the map through the pose, and fall back without one", () => {
  const byId = (id: string) => manifest.cases.find((entry) => entry.id === id);
  const identity = byId("w2-neck-100-nodetect").map.sha256; // neck length needs a head above visible shoulders
  for (const id of ["w2-torso-100", "w2-neck-100", "w2-waistlen-100", "w2-torso-100-nodetect"]) assert.notEqual(byId(id).map.sha256, identity, id);
  for (const id of ["w2-neck-nose-below", "w2-torso-low-shoulders"]) assert.equal(byId(id).map.sha256, identity, id);
  // visibility 0.6 counts as seen, an undefined visibility as 1, and only the first person is read
  for (const id of ["w2-all-visibility-edge", "w2-all-no-visibility", "w2-all-two-people"]) assert.equal(byId(id).map.sha256, byId("w2-all-100").map.sha256, id);
  // a hidden shoulder, no person found and poses not requested all take the body.neck fallback
  for (const id of ["w2-all-empty-poses", "w2-all-face-only"]) assert.equal(byId(id).map.sha256, byId("w2-all-hidden-shoulder").map.sha256, id);
  assert.equal(byId("w2-reject-waistright").expectError, -4);
  assert.ok(manifest.cases.some((entry) => entry.detection?.bin !== undefined), "photo cases are in the manifest");
});

test("w2 mixed versions take their own path per lane, and a mirrored shoulder pair reads the same", () => {
  const sha = (id: string) => manifest.cases.find((entry) => entry.id === id).map.sha256;
  const all = new Set(["w2-all-100", "w2-mixed-torso-old-neck-v1", "w2-mixed-torso-v1-neck-old", "w2-all-mid-v1"].map(sha));
  assert.equal(all.size, 4);
  assert.equal(sha("w2-all-swapped-shoulders"), sha("w2-all-100"));
});

test("w3 shape draws only with a seen torso pose, spares the matching head, and refuses other versions", () => {
  const byId = (id: string) => manifest.cases.find((entry) => entry.id === id);
  const sha = (id: string) => byId(id).map.sha256;
  const identity = sha("w3-100-nodetect");
  // no detection, no pose, a hidden hip or shoulder, a span under 0.01 and an axis off the image leave the row-remapped map as is
  for (const id of ["w3-100-no-pose", "w3-100-empty-poses", "w3-100-hidden-hip", "w3-100-hidden-shoulder", "w3-100-narrow-span", "w3-100-off-image"]) assert.equal(sha(id), identity, id);
  for (const id of ["w3-100", "w3-neg100", "w3-050", "w3-100-turned-head", "w3-100-near-edge"]) assert.notEqual(sha(id), identity, id);
  // a mask, an undefined visibility, a second person and the version-2 default change nothing; slider values past the ends clamp
  for (const id of ["w3-100-no-mask", "w3-100-no-visibility", "w3-100-visibility-edge", "w3-100-two-people", "w3-over-range"]) assert.equal(sha(id), sha("w3-100"), id);
  assert.equal(sha("w3-under-range"), sha("w3-neg100"));
  assert.equal(sha("w3-neg050-swapped-sides"), sha("w3-neg050"));
  // the nose picks the head among several faces; with no match or no head at all nothing is spared
  for (const id of ["w3-100-two-faces-nose-second", "w3-100-two-faces-nose-first"]) assert.equal(sha(id), sha("w3-100"), id);
  for (const id of ["w3-100-two-faces-nose-between", "w3-100-tiny-face", "w3-100-no-faces"]) assert.equal(sha(id), sha("w3-100-pose-only"), id);
  assert.notEqual(sha("w3-100-pose-only"), sha("w3-100"));
  // bodyWidth 0 draws no shape in any version; a drawing bodyWidth needs version 2
  assert.equal(sha("w3-version1-zero-torso"), sha("w3-zero-torso"));
  for (const id of ["w3-reject-version1", "w3-reject-no-version", "w3-reject-old-leg-path", "w3-reject-waistleft", "w3-reject-waistright"]) assert.equal(byId(id).expectError, -4, id);
  assert.equal(byId("w1-reject-bodywidth").expectError, -4);
  assert.ok(manifest.cases.some((entry) => entry.lane === "w3" && entry.detection?.bin === "juri-fullbody-standing"), "full-body photo case");
});

test("w4 blobs draw only with a seen pose, keep the visibility and size limits, and refuse the old leg path", () => {
  const byId = (id: string) => manifest.cases.find((entry) => entry.id === id);
  const sha = (id: string) => byId(id).map.sha256;
  const identity = sha("w4-all8-nodetect"); // blob keys are active, but nothing is drawn: the plain map
  // no pose, an empty pose list, a first person with a hidden shoulder, joints just under 0.6, a shoulder span or a segment of exactly the limit
  for (const id of ["w4-all8-no-pose", "w4-all8-empty-poses", "w4-all8-two-people-first-hidden", "w4-all8-visibility-just-below", "w4-arm-just-below", "w4-all8-hidden-shoulder", "w4-span-exactly-2px"]) assert.equal(sha(id), identity, id);
  for (const id of ["w4-span-just-over-2px", "w4-all8-visibility-edge", "w4-all8-hidden-elbow", "w4-all8-hidden-hip", "w4-all8-hidden-ankle"]) assert.notEqual(sha(id), identity, id);
  assert.notEqual(sha("w4-upper-arm-exactly-1px"), sha("w4-upper-arm-just-over-1px"));
  assert.notEqual(sha("w4-forearm-exactly-1px"), sha("w4-forearm-just-over-1px"));
  // exactly 0.6 and an undefined visibility are seen, and a mask, the faces or a second person change nothing
  for (const id of ["w4-all8-visibility-edge", "w4-all8-no-visibility", "w4-all8-no-mask", "w4-all8-pose-only"]) assert.equal(sha(id), sha("w4-all8-100"), id);
  assert.equal(sha("w4-all8-two-people"), sha("w4-all8-neg"));
  assert.equal(sha("w4-arm-edge-only"), sha("w4-arm-100"));
  // slider values past the ends clamp; a negative unipolar key is 0 and draws nothing at all
  for (const [id, same] of [["w4-chest-over-range", "w4-chest-100"], ["w4-arm-under-range", "w4-arm-neg100"], ["w4-shoulder-over-range", "w4-shoulder-100"]]) assert.equal(sha(id), sha(same), id);
  for (const id of ["w4-shoulder-neg050", "w4-all8-unipolar-neg"]) assert.equal(byId(id).map, null, id);
  // thigh and shank are blobs on legWidthVersion 1 only; the old leg path is refused unless the value is 0
  for (const id of ["w4-reject-thigh-no-version", "w4-reject-shank-no-version", "w4-reject-thigh-version2", "w4-reject-waistleft", "w1-reject-thigh"]) assert.equal(byId(id).expectError, -4, id);
  assert.equal(sha("w4-no-version-zero-legs"), sha("w4-chest-100"));
  assert.equal(sha("w4-version2-zero-legs"), sha("w4-arm-100"));
  assert.notEqual(sha("w4-thigh-100"), identity);
  assert.ok(manifest.cases.some((entry) => entry.lane === "w4" && entry.detection?.bin === "juri-fullbody-standing"), "full-body photo case");
  assert.ok(manifest.cases.some((entry) => entry.lane === "w4" && entry.detection?.bin === "A6"), "two-person photo case");
});

test("w4 fold guard cuts overlapping blobs back, and measures against the map's own minimum when that is lower", () => {
  assert.ok(spying, "the fold spy needs --experimental-test-module-mocks (scripts/run-tests.mjs passes it); never skip");
  quick();
  const scales = (id: string) => foldScales.get(id);
  // the guard runs once per recipe with a drawn blob, and the bisection ends on a multiple of 1/4096
  for (const id of ["w4-fold-arm-pelvis", "w4-upper-arm-exactly-1px"]) {
    const [scale, ...rest] = scales(id)!;
    assert.deepEqual(rest, [], id);
    assert.ok(scale < 1 && scale > 0 && Number.isInteger(scale * 4096), `${id} ${scale}`);
  }
  // the map already has a Jacobian of 0.03 here: the guard compares with that, so it leaves the move alone
  for (const id of ["w4-prefolded-chest-neg", "w4-all8-100"]) assert.deepEqual(scales(id), [1], id);
  // no blob drawn, the guard is not asked
  for (const id of ["w4-all8-nodetect", "w4-all8-no-pose", "w4-all8-hidden-shoulder", "w4-shoulder-neg050"]) assert.deepEqual(scales(id), [], id);
});

test("w5 waist contour draws only with one seen torso, at most one face and a mask that agrees, and keeps its limits exact", () => {
  const byId = (id: string) => manifest.cases.find((entry: any) => entry.id === id);
  const sha = (id: string) => byId(id).map.sha256;
  const identity = sha("w5-nodetect"); // the sliders are active, so a map exists, but nothing is drawn into it
  // no pose, two people, two faces, no mask, a hidden or undefined or infinite joint, a person that is no torso
  const plain = [
    "w5-no-pose", "w5-empty-poses", "w5-two-poses", "w5-two-faces", "w5-two-faces-no-mask", "w5-pose-only", "w5-no-mask", "w5-background-only", "w5-all-person",
    "w5-decoys-only", "w5-hidden-left-shoulder", "w5-hidden-right-shoulder", "w5-hidden-left-hip", "w5-hidden-right-hip", "w5-visibility-just-below",
    "w5-no-visibility", "w5-visibility-infinite", "w5-x-on-one", "w5-x-on-zero", "w5-y-on-zero", "w5-y-on-one", "w5-mask-1x1", "w5-mask-2x2", "w5-skin-weak",
    "w5-plane-outside-window", "w5-left-at-centre", "w5-touches-left-edge", "w5-touches-right-edge", "w5-near-left-edge-touching", "w5-near-right-edge-touching",
  ];
  for (const id of plain) assert.equal(sha(id), identity, id);
  // exactly on a limit draws, one step past it does not (pose span 0.08, torso width 0.06 and 0.7, hip width 0.035, a mask span of a quarter
  // and of one and a half torso widths)
  for (const [kept, dropped] of [["w5-span-008-exact", "w5-span-008-below"], ["w5-torso-006-exact", "w5-torso-006-below"], ["w5-torso-07-exact", "w5-torso-07-above"],
    ["w5-hips-0035-exact", "w5-hips-0035-below"], ["w5-span-quarter-exact", "w5-span-under-quarter"], ["w5-span-one-and-half-exact", "w5-span-over-one-and-half"]]) {
    assert.notEqual(sha(kept), identity, kept);
    assert.equal(sha(dropped), identity, dropped);
  }
  // visibility 0.6, one face and none, the unit square's inside edge, a mirrored torso and any mask size from 3 cells a side draw
  for (const id of ["w5-visibility-edge", "w5-no-faces", "w5-faces-not-requested", "w5-x-just-under-one", "w5-x-tiny", "w5-y-tiny", "w5-y-just-under-one", "w5-swapped-sides",
    "w5-mask-256", "w5-mask-64x48", "w5-mask-48x96", "w5-mask-37x101", "w5-mask-16x8", "w5-mask-high-4rows", "w5-mask-low-4rows", "w5-mask-high-4rows-far", "w5-mask-low-4rows-far", "w5-clothes-weak", "w5-skin-sure",
    "w5-near-right-edge", "w5-near-left-edge", "w5-center-cell-floor"]) assert.notEqual(sha(id), identity, id);
  // a slider past the ends clamps; the first version and a version other than 1 draw the same, and not what version 1 draws
  assert.equal(sha("w5-over-range"), sha("w5-asym-100"));
  assert.equal(sha("w5-version-2-is-first"), sha("w5-first-version-pair"));
  assert.notEqual(sha("w5-first-version-pair"), sha("w5-pair-100"));
  // the clothes plane is read before body skin, the nearest row below the waist before the one above, and f32 cells compare as f64
  assert.notEqual(sha("w5-clothes-over-skin"), sha("w5-skin-sure"));
  assert.notEqual(sha("w5-below-before-above"), sha("w5-above-when-no-below"));
  assert.notEqual(sha("w5-round-tie"), sha("w5-round-tie-even"));
  // zero sliders move nothing: no map without another lane, the torso map with one
  assert.equal(byId("w5-zero-sliders-no-map").map, null);
  assert.notEqual(byId("w5-zero-sliders-with-torso").map, null);
  // waistLeft and waistRight (the old waist) and the other excluded fields stay refused
  for (const id of ["w5-reject-waistleft", "w5-reject-waistright", "w5-reject-keepheight", "w5-reject-bodywidth-version1", "w5-reject-old-leg-path"]) assert.equal(byId(id).expectError, -4, id);
  assert.equal(byId("w5-asym-with-jaw").expectError ?? null, expectedError(byId("w5-asym-with-jaw").recipe)); // a face key: refused while its stage is not ported
  for (const bin of ["juri-fullbody-standing", "juri-fullbody-seated", "A4", "A5", "B4", "B5", "A6", "B2", "juri-frontal"]) {
    assert.ok(manifest.cases.some((entry: any) => entry.lane === "w5" && entry.detection?.bin === bin), `photo case ${bin}`);
  }
});

test("w6 combines the 15 body keys in composeWarp's order, and a detection that lacks a lane's input drops just that lane", () => {
  const byId = (id: string) => manifest.cases.find((entry: any) => entry.id === id);
  const sha = (id: string) => byId(id).map.sha256;
  // the sweep's key list: 15 keys, the waist contour once (its two linked sliders carry one value)
  const full = byId("w6-nodetect-max").recipe.body;
  for (const key of ["torso", "neckLength", "waistLength", "height", "legs", "shoulder", "trapezius", "neckWidth", "chest", "arm", "bodyWidth", "pelvis", "thigh", "shank", "waistContourLeft", "waistContourRight"]) assert.equal(full[key], 1, key);
  assert.equal(full.waistContourLinked, true);
  // no pose: the blobs, the body width and the waist contour have nothing to read, so a mask changes nothing against no detection at all
  assert.equal(sha("w6-synth-max-no-pose"), sha("w6-nodetect-max"));
  // the waist contour needs a mask, exactly one person and at most one face: without it the map is the one without that slider
  for (const name of ["no-mask", "two-faces", "two-poses"]) assert.equal(sha(`w6-synth-max-${name}`), sha(`w6-synth-max-${name}-no-waist`), name);
  // with all of them the contour draws, and the other lanes still draw without it
  assert.notEqual(sha("w6-synth-max"), sha("w6-synth-max-no-waist"));
  assert.notEqual(sha("w6-synth-max-no-waist"), sha("w6-nodetect-max"));
  // the same slider values on photos in the first-person lanes: the manifest has the sweep's combinations on both photos, and the caps
  for (const tag of ["standing", "seated"]) {
    for (const id of ["ends-max", "ends-other", "ends-alt-a", "ends-alt-b", "caps-pos", "caps-neg", "caps-worst-standing", "caps-worst-seated", "seed-000", "seed-001"]) {
      assert.ok(byId(`w6-${id}-${tag}`), `w6-${id}-${tag}`);
    }
    assert.notEqual(sha(`w6-ends-max-${tag}`), sha(`w6-ends-other-${tag}`), tag);
  }
  assert.ok(manifest.cases.filter((entry: any) => entry.lane === "w6" && entry.detection?.bin === "juri-fullbody-standing").length > 30);
});

test("the Rust face key list is faceKeys.ts FACE_KEYS in the same order", () => {
  const source = readFileSync(new URL("../native/retouch-core/src/recipe.rs", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("// FACE_KEYS_BEGIN"), source.indexOf("// FACE_KEYS_END"));
  const listed = [...block.slice(block.indexOf("= [")).matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(listed, [...FACE_KEYS]);
});
