import assert from "node:assert/strict";
import { it } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

const controlsPlugin = {
  name: "capture-retouch-controls",
  setup(build: import("esbuild").PluginBuild) {
    build.onResolve({ filter: /\/RetouchFacePicker$/ }, () => ({ path: "picker", namespace: "retouch-test" }));
    build.onResolve({ filter: /\/RetouchKeySlider$/ }, () => ({ path: "slider", namespace: "retouch-test" }));
    build.onLoad({ filter: /.*/, namespace: "retouch-test" }, ({ path }) => ({
      loader: "js",
      contents: path === "picker"
        ? "export function RetouchFacePicker(props) { globalThis.auditPickers.push(props); return null; }"
        : "export function RetouchKeySlider(props) { globalThis.auditSliders.push(props); return null; }",
    }));
  },
};

const fixture = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { DEFAULT_RECIPE } from "./ui/src/lib/retouch/recipe";
  import { RetouchFaceShapeGroup } from "./ui/src/components/canvas-mode/retouch/RetouchFaceShapeGroup";
  import { RetouchWaistGroup } from "./ui/src/components/canvas-mode/retouch/RetouchWaistGroup";
  export function run() {
    let recipe = DEFAULT_RECIPE;
    const controller = {
      recipe, applying: false,
      detection: { status: "ready", result: { faces: [[], []], segmentation: {},
        poses: [Array.from({ length: 33 }, () => ({ x: .5, y: .5, z: 0, visibility: 1 }))] } },
      setRecipe(update) { recipe = typeof update === "function" ? update(recipe) : update; },
    };
    globalThis.auditPickers = [];
    globalThis.auditSliders = [];
    renderToStaticMarkup(createElement(RetouchFaceShapeGroup, { retouch: controller, open: true, onToggle() {} }));
    globalThis.auditPickers[0].onSelect(1);
    const selection = { face: recipe.face.selected, skin: recipe.skin.selected };
    controller.recipe = recipe;
    renderToStaticMarkup(createElement(RetouchWaistGroup, { retouch: controller, open: true, onToggle() {} }));
    const torso = globalThis.auditSliders.find(slider => slider.onChange.toString().includes("torso:"));
    if (!torso) throw new Error("torso callback missing");
    torso.onChange(.1);
    globalThis.auditSliders = [];
    controller.recipe = recipe;
    renderToStaticMarkup(createElement(RetouchWaistGroup, { retouch: controller, open: true, onToggle() {} }));
    const torsoAfter = globalThis.auditSliders.find(slider => slider.onChange.toString().includes("torso:"));
    torsoAfter.onChange(torsoAfter.value + .1);
    globalThis.auditSliders = [];
    controller.recipe = recipe;
    renderToStaticMarkup(createElement(RetouchWaistGroup, { retouch: controller, open: true, onToggle() {} }));
    const torsoTwice = globalThis.auditSliders.find(slider => slider.onChange.toString().includes("torso:"));
    return {
      selection,
      torsoStored: recipe.body.torso,
      torsoShown: torsoTwice.value,
      torsoDisabled: torsoTwice.disabled,
    };
  }
`;

it("keeps face and skin selection synchronized from the face-shape picker", async () => {
  const controls = await loadUiModule<{ run: () => { selection: { face: number; skin: number } } }>(fixture, [controlsPlugin]);
  assert.deepEqual(controls.run().selection, { face: 1, skin: 1 });
});

it("preserves fractional body values in the slider and keeps available controls enabled", async () => {
  const controls = await loadUiModule<{ run: () => { torsoStored: number; torsoShown: number; torsoDisabled: boolean } }>(fixture, [controlsPlugin]);
  const result = controls.run();
  assert.equal(result.torsoStored, 0.002);
  assert.equal(result.torsoShown, 0.2);
  assert.equal(result.torsoDisabled, false);
});
