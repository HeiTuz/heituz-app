import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { reactStub } from "./panelHooksStub.ts";

// The face picker is replaced by a recorder so a test can press a chip without a browser.
const pickerRecorder: Plugin = { name: "face-picker-recorder", setup(build) {
  build.onResolve({ filter: /\/RetouchFacePicker$/ }, () => ({ path: "picker", namespace: "face-test" }));
  build.onLoad({ filter: /.*/, namespace: "face-test" }, () => ({
    loader: "js", contents: "export function RetouchFacePicker(props) { globalThis.facePickers.push(props); return null; }",
  }));
} };

const FIXTURE = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { DEFAULT_RECIPE } from "./ui/src/lib/retouch/recipe";
  import { withFaceValue as setFace } from "./ui/src/lib/retouch/faceKeys";
  import { RetouchFaceShapeGroup } from "./ui/src/components/canvas-mode/retouch/RetouchFaceShapeGroup";
  import { RetouchPortraitPanel } from "./ui/src/components/canvas-mode/retouch/RetouchPortraitPanel";
  const faces = [[], []];
  const detection = { status: "ready", result: { faces, segmentation: {}, poses: [] } };
  export function panelMarkup() {
    const retouch = { recipe: DEFAULT_RECIPE, applying: false, neutral: true, imageKey: "k", detection, outputScale: 1,
      brushOpen: false, bodyOpen: false, spotOn: false, setBrushOpen() {}, setBodyOpen() {}, setRecipe() {} };
    globalThis.facePickers = [];
    return renderToStaticMarkup(createElement(RetouchPortraitPanel, { retouch }));
  }
  export function pressChip(which) {
    let recipe = { ...DEFAULT_RECIPE, face: setFace(DEFAULT_RECIPE.face, "jaw", 30, "both") };
    const retouch = {
      get recipe() { return recipe; }, applying: false, neutral: false, imageKey: "k", detection, outputScale: 1,
      brushOpen: false, bodyOpen: false, spotOn: false, setBrushOpen() {}, setBodyOpen() {},
      setRecipe(update) { recipe = typeof update === "function" ? update(recipe) : update; },
    };
    globalThis.facePickers = [];
    const view = which === "group" ? RetouchFaceShapeGroup : RetouchPortraitPanel;
    const props = which === "group" ? { retouch, open: true, onToggle() {} } : { retouch };
    renderToStaticMarkup(createElement(view, props));
    globalThis.facePickers[0].onSelect(1);
    return { selected: recipe.face.selected, skinSelected: recipe.skin.selected, selectedFace: recipe.selectedFace,
      shownJaw: recipe.face.values.jaw, keptJaw: recipe.otherFaces?.[0]?.values.jaw };
  }
`;

for (const which of ["group", "panel"] as const) {
  test(`face chip of the ${which} goes through selectFace: the face being left keeps its values`, async () => {
    const module = await loadUiModule<{ pressChip(which: string): Record<string, number | undefined> }>(FIXTURE, [pickerRecorder]);
    assert.deepEqual(module.pressChip(which), { selected: 1, skinSelected: 1, selectedFace: 1, shownJaw: 0, keptJaw: 30 });
  });
}

// The landmark overlay must ask for the warp of the whole recipe (other faces included), never compose a four-argument one.
const warpStub: Plugin = { name: "overlay-warp-stub", setup(build) {
  build.onResolve({ filter: /\/warpMap$/ }, (args) => (args.importer.endsWith("RetouchLandmarkOverlay.tsx")
    ? { path: "warp", namespace: "overlay-test" } : undefined));
  build.onLoad({ filter: /.*/, namespace: "overlay-test" }, () => ({
    loader: "js", contents: `
      export function composeRecipeWarp(recipe, result) { globalThis.overlayCalls.push({ recipe, result }); return null; }`,
  }));
} };

test("the landmark overlay composes its warp from the whole recipe", async () => {
  const module = await loadUiModule<{ draw(): { calls: number; sameRecipe: boolean; otherFacesSeen: boolean } }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { DEFAULT_RECIPE } from "./ui/src/lib/retouch/recipe";
    import { RetouchLandmarkOverlay } from "./ui/src/components/canvas-mode/retouch/RetouchLandmarkOverlay";
    export function draw() {
      globalThis.overlayCalls = [];
      const recipe = { ...DEFAULT_RECIPE, otherFaces: { 1: { ...DEFAULT_RECIPE.face, selected: 1 } } };
      renderToStaticMarkup(createElement(RetouchLandmarkOverlay, { result: { faces: [], poses: [] }, recipe }));
      const [call] = globalThis.overlayCalls;
      return { calls: globalThis.overlayCalls.length, sameRecipe: call?.recipe === recipe, otherFacesSeen: Boolean(call?.recipe.otherFaces?.[1]) };
    }`, [warpStub]);
  assert.deepEqual(module.draw(), { calls: 1, sameRecipe: true, otherFacesSeen: true });
  // The warp comes through a WarpCache (the renderer's own memo, keyed on warp-relevant fields), so a recipe edit that cannot move a pixel rebuilds nothing.
  assert.match(readFileSync("ui/src/components/canvas-mode/retouch/RetouchLandmarkOverlay.tsx", "utf8"), /new WarpCache\(composeRecipeWarp\)/);
});

// ---- why a face cannot be adjusted -----------------------------------------------------------------------------------------

const RETOUCH = "ui/src/components/canvas-mode/retouch";
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

/** A face made `factor` times as wide about its own middle: the same landmarks, so only the pixel width changes. */
function shrunk(face: Landmark[], factor: number): Landmark[] {
  const cx = (face[234].x + face[454].x) / 2, cy = (face[234].y + face[454].y) / 2;
  return face.map((p) => ({ ...p, x: cx + (p.x - cx) * factor, y: cy + (p.y - cy) * factor }));
}
/** The nose tip pushed to the side until the head reads as a profile. */
function turned(face: Landmark[]): Landmark[] {
  const copy = face.map((p) => ({ ...p }));
  const mid = (copy[234].x + copy[454].x) / 2, half = (copy[454].x - copy[234].x) / 2;
  copy[1] = { ...copy[1], x: mid + 1.4 * half };
  return copy;
}

const two = twoFaceDetection();
const mask = realDetection().segmentation;
const withFaces = (faces: Landmark[][] | null, segmentation: typeof mask = mask): DetectionResult => ({ ...two, faces, segmentation });
const SCENARIOS = {
  none: null,
  noFacesKey: { ...two, faces: null } as DetectionResult,
  noFace: withFaces([]),
  noMask: withFaces(two.faces, null),
  allSmall: withFaces(two.faces!.map((face) => shrunk(face, 0.05))),
  allGood: withFaces(two.faces),
  secondSmall: withFaces([two.faces![0], shrunk(two.faces![1], 0.05)]),
  secondProfile: withFaces([two.faces![0], turned(two.faces![1])]),
};

const STATUS_FIXTURE = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { DEFAULT_RECIPE, selectFace } from "./ui/src/lib/retouch/recipe";
  import { RetouchFaceShapeGroup } from "./${RETOUCH}/RetouchFaceShapeGroup";
  export function render(status, result, selected) {
    const recipe = selectFace(DEFAULT_RECIPE, selected);
    const retouch = { recipe, applying: false, retryDetection() {}, setRecipe() {}, detection: { status, result } };
    globalThis.facePickers = []; globalThis.keyRows = [];
    const markup = renderToStaticMarkup(createElement(RetouchFaceShapeGroup, { retouch, open: true, onToggle() {} }));
    return { markup, reasons: globalThis.facePickers[0]?.reasons ?? null, rowsReady: [...new Set(globalThis.keyRows.map((row) => row.ready))] };
  }
`;
// The row is recorded by the same loader that serves the picker recorder.
const recorders: Plugin[] = [{ name: "face-recorders", setup(build) {
  build.onResolve({ filter: /\/RetouchFacePicker$/ }, () => ({ path: "picker", namespace: "face-recorders" }));
  build.onResolve({ filter: /\/RetouchFaceKeyRow$/ }, () => ({ path: "row", namespace: "face-recorders" }));
  build.onLoad({ filter: /.*/, namespace: "face-recorders" }, ({ path }) => ({ loader: "js", contents: path === "picker"
    ? "export function RetouchFacePicker(props) { globalThis.facePickers.push(props); return null; }"
    : "export function RetouchFaceKeyRow(props) { globalThis.keyRows.push(props); return null; }" }));
} }];

import { faceUnavailableReason, facesAdjustable } from "../ui/src/lib/retouch/face/adjustable.ts";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { realDetection } from "./_retouchFaceRealFixture.ts";
import { twoFaceDetection } from "./_retouchTwoFaceFixture.ts";
import { retouchFaceText } from "../ui/src/i18n/uiRetouchFace.ts";
import { portraitPanelLabels } from "../ui/src/i18n/retouchPortraitPanel.ts";
import { CHIP_REASON_TEXT, FACE_REASON_TEXT, UNAVAILABLE_TEXT } from "../ui/src/components/canvas-mode/retouch/faceStatusModel.ts";

test("every reason the engine can give has its own sentence in all four languages", () => {
  const unavailable = new Set(Object.values(SCENARIOS).map((detection) => faceUnavailableReason(detection)).filter((reason) => reason !== null));
  assert.deepEqual([...unavailable].sort(), Object.keys(UNAVAILABLE_TEXT).sort(), "the table covers exactly the codes the engine returns");
  const unadjustable = new Set(Object.values(SCENARIOS).flatMap((detection) => facesAdjustable(detection))
    .flatMap((entry) => ("reason" in entry ? [entry.reason] : [])).concat("outOfRange"));
  assert.deepEqual([...unadjustable].sort(), Object.keys(CHIP_REASON_TEXT).sort());
  assert.deepEqual(Object.keys(FACE_REASON_TEXT).sort(), Object.keys(CHIP_REASON_TEXT).sort());
  for (const locale of LOCALES) {
    for (const table of [UNAVAILABLE_TEXT, CHIP_REASON_TEXT, FACE_REASON_TEXT]) {
      const sentences = Object.values(table).map((key) => retouchFaceText(locale, key));
      assert.ok(sentences.every((sentence) => sentence.length > 0), locale);
      assert.equal(new Set(sentences).size, sentences.length, `${locale}: each reason reads differently`);
    }
  }
});

test("the face group says why the tools are unavailable and offers another detection only when asking again could help", async () => {
  const module = await loadUiModule<{ render(status: string, result: unknown, selected: number): { markup: string; reasons: (string | null)[] | null; rowsReady: boolean[] } }>(STATUS_FIXTURE, recorders);
  const text = (key: Parameters<typeof retouchFaceText>[1]) => retouchFaceText("ko", key);
  const view = (status: string, scenario: keyof typeof SCENARIOS, selected = 0) => module.render(status, SCENARIOS[scenario], selected);
  const retry = text("retryDetect");

  const failed = view("failed", "none");
  assert.ok(failed.markup.includes(retry), "a failed detection can be asked again");
  const empty = view("ready", "none");
  assert.ok(empty.markup.includes(text("reasonNotDetected")) && empty.markup.includes(retry));
  const noFacesKey = view("ready", "noFacesKey");
  assert.ok(noFacesKey.markup.includes(text("reasonNotDetected")) && noFacesKey.markup.includes(retry));
  for (const [scenario, key] of [["noFace", "reasonNoFace"], ["noMask", "reasonNoSegmentation"], ["allSmall", "reasonNoneAdjustable"]] as const) {
    const shown = view("ready", scenario);
    assert.ok(shown.markup.includes(text(key)), scenario);
    assert.ok(!shown.markup.includes(retry), `${scenario}: nothing to detect again`);
    assert.deepEqual(shown.rowsReady, [false], `${scenario}: the rows stay locked`);
  }
  assert.ok(!view("loading", "none").markup.includes(retry));
});

test("a face that cannot be adjusted says why beside its chip and under the chips, and locks the rows only while it is selected", async () => {
  const module = await loadUiModule<{ render(status: string, result: unknown, selected: number): { markup: string; reasons: (string | null)[] | null; rowsReady: boolean[] } }>(STATUS_FIXTURE, recorders);
  const small = retouchFaceText("ko", "chipSmall"), profile = retouchFaceText("ko", "chipProfile");
  const second = module.render("ready", SCENARIOS.secondSmall, 1);
  assert.deepEqual(second.reasons, [null, small]);
  assert.ok(second.markup.includes(retouchFaceText("ko", "faceSmall")));
  assert.deepEqual(second.rowsReady, [false], "the selected face is too small: the rows are locked");
  const first = module.render("ready", SCENARIOS.secondSmall, 0);
  assert.deepEqual(first.rowsReady, [true]);
  assert.ok(!first.markup.includes(retouchFaceText("ko", "faceSmall")), "no notice while the selected face is fine");
  assert.deepEqual(module.render("ready", SCENARIOS.secondProfile, 1).reasons, [null, profile]);
  assert.deepEqual(module.render("ready", SCENARIOS.allGood, 1).reasons, [null, null]);
});

// ---- asking again ----------------------------------------------------------------------------------------------------------

const detectorFake: Plugin = { name: "detector-fake", setup(build) {
  build.onResolve({ filter: /\/retouchDetector$/ }, () => ({ path: "detector", namespace: "detector-fake" }));
  build.onResolve({ filter: /\/detectSource$/ }, () => ({ path: "source", namespace: "detector-fake" }));
  build.onLoad({ filter: /.*/, namespace: "detector-fake" }, ({ path }) => ({ loader: "js", contents: path === "source"
    ? "export const detectionBlob = async () => 'blob';"
    : `export class DetectorError extends Error {}
       export const calls = [];
       export const disposeRetouchDetector = () => {};
       export const getRetouchDetector = () => ({ detect: async (request) => { calls.push(request.imageId); return { imageId: request.imageId }; } });` }));
} };

test("bumping the attempt detects the same image again, and the controller drops its remembered face answer first", async () => {
  const module = await loadUiModule<{ run(): Promise<number[]> }>(`
    import { begin, reset, commit } from "hooks-stub-control";
    import { calls } from "./ui/src/lib/retouch/retouchDetector";
    import { useRetouchDetection } from "./${RETOUCH}/useRetouchDetection";
    const kinds = ["face"];
    const imageRef = { current: { complete: true, naturalWidth: 10, addEventListener() {}, removeEventListener() {} } };
    export async function run() {
      reset(); calls.length = 0;
      const render = (attempt) => { begin(); useRetouchDetection(true, "photo.png", imageRef, kinds, attempt); commit(); };
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      render(0); await settle();
      render(0); await settle();   // nothing changed: no second detection
      const before = calls.length;
      render(1); await settle();
      return [before, calls.length];
    }`, [reactStub(["useRetouchDetection.ts"]), detectorFake]);
  assert.deepEqual(await module.run(), [1, 2]);
  const hook = readFileSync(`${RETOUCH}/useCanvasRetouch.ts`, "utf8");
  assert.match(hook, /setCachedFace\(null\);\s*setDetectAttempt\(/);
});

test("the portrait panel lists only the groups that work: the five coming-soon groups are gone", async () => {
  const module = await loadUiModule<{ panelMarkup(): string }>(FIXTURE, [pickerRecorder]);
  const markup = module.panelMarkup();
  const labels = portraitPanelLabels("ko");
  // Group order is fixed by the labels module (the contract test pins groups[2]); only the indexes that have controls are shown.
  for (const shown of [0, 1, 2, 5, 6, 9]) assert.ok(markup.includes(labels.groups[shown]), labels.groups[shown]);
  for (const gone of [3, 4, 7, 8, 10]) assert.ok(!markup.includes(labels.groups[gone]), labels.groups[gone]);
  assert.ok(!markup.includes(` · ${labels.pending}`), "no group is marked as coming soon");
  assert.doesNotMatch(readFileSync(`${RETOUCH}/RetouchPortraitPanel.tsx`, "utf8"), /pendingGroup/);
});
