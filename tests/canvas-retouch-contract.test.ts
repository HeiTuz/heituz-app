import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { touchLen } from "./_cssLength.ts";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
const LIB_DIR = "ui/src/lib/retouch";
const UI_DIR = "ui/src/components/canvas-mode/retouch";
const sources = (dir: string) => readdirSync(join(root, dir)).filter((name) => /\.tsx?$/.test(name)).map((name) => `${dir}/${name}`);
// The R1/R1b color path only. The R2 detection files (workers, MediaPipe backend, asset loading) live in the same
// folder but legitimately load local models, so they are not held to the no-network rule of this contract.
const R1_LIB = new Set([
  "colorMath.ts", "curveEdit.ts", "histogram.ts", "levelsHandles.ts", "lutBake.ts", "monotoneSpline.ts",
  "picks.ts", "png.ts", "recipe.ts", "renderer.ts", "shaders.ts",
]);
const retouchFiles = [
  ...sources(LIB_DIR).filter((file) => R1_LIB.has(file.slice(LIB_DIR.length + 1))),
  ...sources(UI_DIR),
];

describe("canvas retouch contract", () => {
  it("never reaches a provider: the only API calls are the canvas version save", () => {
    for (const file of retouchFiles) {
      const source = read(file);
      assert.doesNotMatch(source, /\bfetch\(/, `${file} must not call fetch`);
      assert.doesNotMatch(source, /postEdit|postGenerate|startRun|createRun|\/api\/(generate|edit|runs|mpw|node)/, `${file} must not start a generation`);
      const apiImports = source.match(/import \{([^}]*)\} from "[./]*\/lib\/api";/);
      if (apiImports) {
        assert.equal(file, `${UI_DIR}/useRetouchApply.ts`);
        assert.deepEqual(apiImports[1].split(",").map((name) => name.trim()).filter(Boolean).sort(), ["createCanvasVersion"]);
      }
    }
  });

  it("bundles no network model or CDN script", () => {
    for (const file of retouchFiles) assert.doesNotMatch(read(file), /https?:\/\/|@mediapipe|onnxruntime|import\(["']http/, file);
  });

  it("makes a new canvas version on every apply and never marks the annotation save as failed", () => {
    const source = read(`${UI_DIR}/useRetouchApply.ts`);
    assert.match(source, /createCanvasVersion\(\{ sourceFilename, image: blob/);
    assert.match(source, /source\.canvasSourceFilename \?\? source\.filename/, "the new version keeps the original as its source");
    assert.doesNotMatch(source, /updateCanvasVersion/, "an apply must not overwrite the version it started from");
    assert.match(source, /applyMergedCanvasImage\(saved\)/);
    assert.doesNotMatch(source, /attachCanvasVersionReference|attachReference/, "an apply attaches no reference by itself: only the follow-up card's \"make from this photo\" does, on both screens");
    assert.match(source, /applied: last && last\.source === sourceName/, "the screen is told which version was saved, for that card");
    const failure = source.slice(source.indexOf("} catch"), source.indexOf("} finally"));
    assert.doesNotMatch(failure, /setCanvasSaveState\("error"\)/, "that state shows the annotation retry button");
    assert.match(failure, /setCanvasSaveState\("idle"\)/);
    assert.match(failure, /showToast\(/);
    assert.doesNotMatch(failure, /setRecipe|resetAll/, "the recipe survives a failed save");
  });

  it("guards the annotation bake behind the app confirm dialog, never window.confirm", () => {
    const hook = read(`${UI_DIR}/useCanvasRetouch.ts`);
    assert.match(hook, /askDiscard\("discardRetouch"\)/);
    assert.match(hook, /runWithRetouchGuard\(\{/);
    for (const file of retouchFiles) assert.doesNotMatch(read(file), /window\.confirm|\bconfirm\(/, file);
    const workspace = read("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx");
    assert.match(workspace, /const guardedApplyCanvas = retouch\.guardApply\(handleApplyCanvas\)/);
    assert.match(workspace, /handleApplyCanvas: guardedApplyCanvas/);
    assert.match(workspace, /"retryVersion": guardedApplyCanvas/);
  });

  it("keeps the panel closed after a cleanup preview ends and turns the clip view off outside the levels tab", () => {
    const hook = read(`${UI_DIR}/useCanvasRetouch.ts`);
    assert.match(hook, /if \(blocked\) close\(\);/);
    assert.match(hook, /if \(tab !== "levels"\) setClipToggle\(CLIP_OFF\);/);
  });

  it("renders a new version at source width and adjusted height with one readback", () => {
    const renderer = read(`${LIB_DIR}/renderer.ts`);
    assert.match(renderer, /return this\.readPixels\(this\.sourceSize\.width, this\.outputHeight, STAGE_FULL\)/);
    assert.match(renderer, /return Math\.round\(this\.sourceSize\.height \* this\.heightScale\)/);
    assert.equal((renderer.match(/gl\.readPixels\(/g) ?? []).length, 1);
    assert.match(renderer, /gl\.isContextLost\(\) \|\| gl\.getError\(\) !== gl\.NO_ERROR\) throw new Error\("retouch_render_failed"\)/);
    assert.equal((renderer.match(/gl\.deleteShader\(/g) ?? []).length, 2, "the shader objects are freed after linking");
    assert.match(renderer, /gl\.texImage2D\(gl\.TEXTURE_2D, 0, gl\.RGBA8, gl\.RGBA, gl\.UNSIGNED_BYTE, image\)/);
  });

  it("wires the panel into canvas mode and blocks it while a cleanup preview is pending", () => {
    const workspace = read("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx");
    assert.match(workspace, /useCanvasRetouch\(\{/);
    assert.match(workspace, /blocked: Boolean\(backgroundCleanupPreview \|\| backgroundCleanupMaskOverlay \|\| isBackgroundCleanupActive\)/);
    assert.match(workspace, /<CanvasRetouchLayer retouch=\{retouch\} \/>/);
    assert.match(read("ui/src/components/canvas-mode/CanvasModeViewer.tsx"), /<CanvasRetouchPanel retouch=\{retouch\} \/>/);
    assert.match(workspace, /<RetouchToolbarButton retouch=\{retouch\}/);
    assert.match(read("ui/src/components/canvas-mode/CanvasToolbar.tsx"), /\{retouchSlot\}/);
    assert.match(read("ui/src/components/canvas-mode/CanvasModeStage.tsx"), /\{canvasOpen \? retouchLayer : null\}/);
    assert.match(read("ui/src/main.tsx"), /styles\/canvas-retouch\.css/);
  });

  it("keeps the panel keys out of the canvas shortcuts and the layout contracts", () => {
    const panel = read(`${UI_DIR}/CanvasRetouchPanel.tsx`);
    assert.match(panel, /onKeyDown=\{swallow\}/);
    assert.match(panel, /onWheel=\{\(event\) => event\.stopPropagation\(\)\}/);
    const css = read("ui/src/styles/canvas-retouch.css");
    assert.match(css, /@media \(max-width: 1179px\)/);
    assert.match(css, new RegExp(String.raw`@media \(max-width: 1179px\)[\s\S]*min-height: ${touchLen()}`), "sheet layouts size touch controls to 44px");
    const tools = read("ui/src/styles/canvas-retouch-tools.css");
    assert.match(tools, new RegExp(String.raw`@media \(max-width: 1179px\)[\s\S]*\.canvas-retouch__handle \{[^}]*height: ${touchLen()}`));
    assert.match(tools, /@media \(max-width: 1179px\)[\s\S]*\.canvas-retouch__curve-hit \{[^}]*r: 40px/);
    assert.doesNotMatch(css + tools, /gradient\(|rgb\(/, "colours come from tokens");
  });

  it("uses a vertical three-panel rail and lets the photo edit screen hide the close button", () => {
    const panel = read(`${UI_DIR}/CanvasRetouchPanel.tsx`);
    const rail = read(`${UI_DIR}/RetouchSideRail.tsx`);
    assert.match(rail, /const PANELS = \["color", "locals", "portrait", "presets"\]/);
    assert.match(rail, /aria-orientation="vertical"/);
    assert.match(panel, /<RetouchSideRail retouch=\{retouch\}/);
    assert.match(read(UI_DIR + "/RetouchPortraitPanel.tsx"), /portraitVisibleKeys/);
    assert.match(read(UI_DIR + "/RetouchFaceShapeGroup.tsx"), /portraitPanelLabels\(locale\)\.groups\[2\]/);
    assert.match(panel, /hideClose \? null : \(\s*<button[^>]*retouch\.close/);
    assert.match(panel, /event\.key === "Escape" && !hideClose/);
    assert.match(panel, /hideClose = false/);
  });

  it("registers the canvas version upload limit as a validated, documented setting", () => {
    assert.match(read("config.ts"), /canvasVersionMaxBytes: pickPositiveInt\(env\.IMGGEN2_CANVAS_VERSION_MAX_BYTES/);
    const keys = read("lib/configKeys.ts");
    assert.match(keys, /"limits\.canvasVersionMaxBytes": "IMGGEN2_CANVAS_VERSION_MAX_BYTES"/);
    assert.match(keys, /^  "limits\.canvasVersionMaxBytes",$/m);
    assert.match(read(".env.example"), /IMGGEN2_CANVAS_VERSION_MAX_BYTES=/);
  });

  it("keeps every touched file under 500 lines", () => {
    const touched = [
      ...retouchFiles, "ui/src/styles/canvas-retouch.css", "ui/src/styles/canvas-retouch-tools.css",
      "ui/src/components/canvas-mode/CanvasModeWorkspace.tsx", "ui/src/components/canvas-mode/CanvasToolbar.tsx",
      "ui/src/components/canvas-mode/CanvasToolbarIcons.tsx", "ui/src/components/canvas-mode/CanvasModeStage.tsx",
      "ui/src/components/canvas-mode/CanvasModeFloatingToolbar.tsx", "ui/src/components/canvas-mode/CanvasModeViewer.tsx",
    ];
    for (const file of touched) assert.ok(read(file).split("\n").length < 500, file);
  });

  it("ships every retouch string in all four locales with the same placeholders", () => {
    const used = new Set<string>();
    for (const file of retouchFiles) for (const match of read(file).matchAll(/\bt\("(canvas\.retouch\.[A-Za-z]+)"/g)) used.add(match[1]);
    assert.ok(used.size > 30);
    const locales = ["ko", "en", "zh-Hans", "zh-Hant"].map((name) => JSON.parse(read(`ui/src/i18n/${name}.json`)));
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const key of used) {
      const values = locales.map((locale) => key.split(".").reduce((node, part) => node?.[part], locale) as unknown);
      for (const value of values) assert.ok(typeof value === "string" && value.length > 0, key);
      assert.equal(new Set(values.map((value) => placeholders(value as string))).size, 1, `${key} placeholders differ`);
    }
    const defined = Object.keys(locales[0].canvas.retouch).map((name) => `canvas.retouch.${name}`);
    const retired = new Set([
      "canvas.retouch.groupSkin", "canvas.retouch.sideLeft", "canvas.retouch.sideRight",
      "canvas.retouch.groupLiquify", "canvas.retouch.tabBody", "canvas.retouch.skinTeethClosed",
      "canvas.retouch.brushHint", "canvas.retouch.tabBrush",
      "canvas.retouch.detecting", "canvas.retouch.detectUnsupported", "canvas.retouch.detectFailed",
      "canvas.retouch.poseFound", "canvas.retouch.poseMissing", "canvas.retouch.bodyManualPose",
      "canvas.retouch.bodyBoundariesHint",
      "canvas.retouch.title", "canvas.retouch.tabColor", "canvas.retouch.tabLevels",
      "canvas.retouch.tabFace", "canvas.retouch.tabsAria", "canvas.retouch.groupPhoto",
      // The compare button is a toggle now and says so in ui/src/i18n/uiRetouchFace.ts (P3-H); the JSON keys are closed to that lane.
      "canvas.retouch.viewOriginal",
      // The face group names the reason (uiRetouchFace.ts: not detected, no face, no mask, none adjustable) instead of one "missing" line.
      "canvas.retouch.faceMissing",
    ]);
    assert.deepEqual(defined.filter((key) => !used.has(key) && !retired.has(key)), [], "locale keys nobody uses");
  });
});
