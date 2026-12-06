import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { reactStub } from "./panelHooksStub.ts";
import { DEFAULT_RECIPE, resetRecipe as resetKeepingFace, selectFace, withColor } from "../ui/src/lib/retouch/recipe.ts";
import { recipeHistoryReducer, createRecipeHistory, canUndoRecipe } from "../ui/src/lib/retouch/recipeHistory.ts";
import { withPoseBoundaries, withSemanticSnapshot } from "../ui/src/components/canvas-mode/retouch/retouchAutoFill.ts";
import { retouchHistoryReducer } from "../ui/src/components/canvas-mode/retouch/retouchHistoryModel.ts";
import type { RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";

const RETOUCH = "ui/src/components/canvas-mode/retouch";
const exposure = (value: number): RetouchRecipe => withColor(DEFAULT_RECIPE, { exposure: value });

// ---- the keyboard decision ---------------------------------------------------------------------------------------------

const SHORTCUTS = `
  import { historyShortcut } from "./${RETOUCH}/useRetouchHistoryShortcuts";
  class FakeElement { constructor(tagName, extra = {}) { this.tagName = tagName; this.isContentEditable = false; Object.assign(this, extra); } }
  globalThis.HTMLElement = FakeElement;
  const press = (key, mods, target) => historyShortcut({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods, target });
  const input = (type) => new FakeElement("INPUT", { type });
  export const cases = {
    undoMeta: press("z", { metaKey: true }, null),
    undoCtrl: press("z", { ctrlKey: true }, null),
    redoShift: press("z", { metaKey: true, shiftKey: true }, null),
    redoCapital: press("Z", { ctrlKey: true, shiftKey: true }, null),
    plainZ: press("z", {}, null),
    alt: press("z", { metaKey: true, altKey: true }, null),
    otherKey: press("y", { metaKey: true }, null),
    numberField: press("z", { metaKey: true }, input("number")),
    textField: press("z", { metaKey: true }, input("text")),
    textarea: press("z", { metaKey: true }, new FakeElement("TEXTAREA")),
    editable: press("z", { metaKey: true }, new FakeElement("DIV", { isContentEditable: true })),
    range: press("z", { metaKey: true }, input("range")),
    rangeRedo: press("z", { metaKey: true, shiftKey: true }, input("range")),
    checkbox: press("z", { metaKey: true }, input("checkbox")),
    button: press("z", { metaKey: true }, new FakeElement("BUTTON")),
  };`;

test("Cmd/Ctrl+Z is undo and Shift adds redo; typed text keeps its own undo but a range does not", async () => {
  const { cases } = await loadUiModule<{ cases: Record<string, string | null> }>(SHORTCUTS);
  assert.deepEqual(cases, {
    undoMeta: "undo", undoCtrl: "undo", redoShift: "redo", redoCapital: "redo", plainZ: null, alt: null, otherKey: null,
    numberField: null, textField: null, textarea: null, editable: null,
    range: "undo", rangeRedo: "redo", checkbox: "undo", button: "undo",
  });
});

const HOOK_FILES = ["useRetouchHistoryShortcuts.ts", "useRetouchHistory.ts"];

const SHORTCUT_HOOK = `
  import { begin, reset, effects } from "hooks-stub-control";
  import { useRetouchHistoryShortcuts } from "./${RETOUCH}/useRetouchHistoryShortcuts";
  class FakeElement { constructor(tagName, extra = {}) { this.tagName = tagName; this.isContentEditable = false; Object.assign(this, extra); } }
  globalThis.HTMLElement = FakeElement;
  export function run(open, event) {
    reset();
    const listeners = [];
    globalThis.window = {
      addEventListener: (name, fn, capture) => listeners.push({ name, fn, capture }),
      removeEventListener: (name, fn) => { const at = listeners.findIndex((l) => l.name === name && l.fn === fn); if (at >= 0) listeners.splice(at, 1); },
    };
    const calls = [];
    begin();
    useRetouchHistoryShortcuts(open, { undo: () => calls.push("undo"), redo: () => calls.push("redo") });
    const cleanups = effects.map(({ effect }) => effect());
    const attached = listeners.map((l) => l.name + (l.capture ? ":capture" : ""));
    let prevented = false, stopped = false;
    for (const l of [...listeners]) l.fn({ key: "z", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: null, ...event,
      preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    cleanups.forEach((cleanup) => cleanup?.());
    return { attached, calls, prevented, stopped, afterCleanup: listeners.length };
  }`;

test("the history shortcut listens only while the panel is open, in the capture phase, and takes the key even with nothing to undo", async () => {
  const hook = await loadUiModule<{ run(open: boolean, event: object): Record<string, unknown> }>(SHORTCUT_HOOK, [reactStub(HOOK_FILES)]);
  assert.deepEqual(hook.run(false, {}), { attached: [], calls: [], prevented: false, stopped: false, afterCleanup: 0 });
  assert.deepEqual(hook.run(true, {}), { attached: ["keydown:capture"], calls: ["undo"], prevented: true, stopped: true, afterCleanup: 0 });
  assert.deepEqual(hook.run(true, { shiftKey: true }), { attached: ["keydown:capture"], calls: ["redo"], prevented: true, stopped: true, afterCleanup: 0 });
  // The unrelated key is left alone for everyone else.
  assert.deepEqual(hook.run(true, { key: "a" }), { attached: ["keydown:capture"], calls: [], prevented: false, stopped: false, afterCleanup: 0 });
});

// ---- the history hook: gestures, resets, automatic fill-ins -----------------------------------------------------------

const HISTORY_HOOK = `
  import { begin, reset } from "hooks-stub-control";
  import { DEFAULT_RECIPE, resetRecipe, selectFace, withColor } from "./ui/src/lib/retouch/recipe";
  import { useRetouchHistory } from "./${RETOUCH}/useRetouchHistory";
  import { withPoseBoundaries } from "./${RETOUCH}/retouchAutoFill";
  const exposure = (recipe) => recipe.color.exposure;
  const withExposure = (value) => (recipe) => withColor(recipe, { exposure: value });
  let hook;
  const read = () => { begin(); hook = useRetouchHistory(DEFAULT_RECIPE); return hook; };
  const snapshot = () => { const h = read(); return { exposure: exposure(h.recipe), canUndo: h.canUndo, canRedo: h.canRedo }; };
  export function dragIsOneStep() {
    reset(); let h = read();
    h.gesture.begin();
    for (const v of [0.1, 0.2, 0.3]) read().setRecipe(withExposure(v));
    h.gesture.end();
    const dragged = snapshot();
    read().undo();
    return { dragged, undone: snapshot() };
  }
  export function keysAreEachAStep() {
    reset(); read();
    for (const v of [0.1, 0.2]) read().setRecipe(withExposure(v));
    read().undo();
    const afterOne = snapshot();
    read().undo();
    const afterTwo = snapshot();
    return { afterOne, afterTwo };
  }
  export function twoDragsAreTwoSteps() {
    reset(); let h = read();
    for (const value of [0.4, 0.8]) {
      h.gesture.begin(); read().setRecipe(withExposure(value)); read().setRecipe(withExposure(value + 0.1)); h.gesture.end();
    }
    read().undo();
    return snapshot();
  }
  export function userResetIsOneStepAndKeepsFace() {
    reset(); read();
    read().setRecipe(withExposure(0.5));
    read().setRecipe((recipe) => selectFace(recipe, 1));
    read().resetWith(resetRecipe);
    const afterReset = { ...snapshot(), selected: read().recipe.face.selected, neutralColor: exposure(read().recipe) === 0 };
    read().undo();
    const afterUndo = { ...snapshot(), selected: read().recipe.face.selected };
    return { afterReset, afterUndo };
  }
  export function imageChangeClears() {
    reset(); read();
    read().setRecipe(withExposure(0.5));
    read().undo();
    read().clear(DEFAULT_RECIPE);
    return snapshot();
  }
  export function autoFillMakesNoStep() {
    reset(); read();
    const boundaries = { neck: 0.15, waist: 0.55, feet: 0.95 };
    read().amend((recipe) => withPoseBoundaries(recipe, boundaries));
    const fresh = { ...snapshot(), neck: read().recipe.body.neck };
    read().setRecipe(withExposure(0.5));
    read().undo();
    // The undone-to recipe carries the filled-in boundaries too: Cmd+Z takes the user's step and nothing else.
    const undone = { ...snapshot(), neck: read().recipe.body.neck };
    return { fresh, undone };
  }
  export function undoEndsTheRunningGesture() {
    reset(); let h = read();
    h.gesture.begin(); read().setRecipe(withExposure(0.1));
    read().undo();
    read().setRecipe(withExposure(0.2));
    const after = snapshot();
    read().undo();
    return { after, back: snapshot() };
  }`;

type Snap = { exposure: number; canUndo: boolean; canRedo: boolean };

test("a drag between begin and end is one undo step", async () => {
  const hook = await loadUiModule<{ dragIsOneStep(): { dragged: Snap; undone: Snap } }>(HISTORY_HOOK, [reactStub(HOOK_FILES)]);
  assert.deepEqual(hook.dragIsOneStep(), {
    dragged: { exposure: 0.3, canUndo: true, canRedo: false },
    undone: { exposure: 0, canUndo: false, canRedo: true },
  });
});

test("changes outside a gesture (keyboard, number box) are a step each; two drags are two steps", async () => {
  const hook = await loadUiModule<{ keysAreEachAStep(): Record<string, Snap>; twoDragsAreTwoSteps(): Snap }>(HISTORY_HOOK, [reactStub(HOOK_FILES)]);
  assert.deepEqual(hook.keysAreEachAStep(), {
    afterOne: { exposure: 0.1, canUndo: true, canRedo: true },
    afterTwo: { exposure: 0, canUndo: false, canRedo: true },
  });
  assert.deepEqual(hook.twoDragsAreTwoSteps(), { exposure: 0.5, canUndo: true, canRedo: true });
});

test("the user's reset is one undoable step that keeps the selected face; a new image clears the history", async () => {
  const hook = await loadUiModule<{
    userResetIsOneStepAndKeepsFace(): { afterReset: Snap & { selected: number; neutralColor: boolean }; afterUndo: Snap & { selected: number } };
    imageChangeClears(): Snap;
  }>(HISTORY_HOOK, [reactStub(HOOK_FILES)]);
  const reset = hook.userResetIsOneStepAndKeepsFace();
  assert.deepEqual(reset.afterReset, { exposure: 0, canUndo: true, canRedo: false, selected: 1, neutralColor: true });
  assert.deepEqual(reset.afterUndo, { exposure: 0.5, canUndo: true, canRedo: true, selected: 1 });
  assert.deepEqual(hook.imageChangeClears(), { exposure: 0, canUndo: false, canRedo: false });
});

test("values the screen fills in make no step and survive an undo of the user's step", async () => {
  const hook = await loadUiModule<{
    autoFillMakesNoStep(): { fresh: Snap & { neck: number }; undone: Snap & { neck: number } };
    undoEndsTheRunningGesture(): { after: Snap; back: Snap };
  }>(HISTORY_HOOK, [reactStub(HOOK_FILES)]);
  const fill = hook.autoFillMakesNoStep();
  assert.deepEqual(fill.fresh, { exposure: 0, canUndo: false, canRedo: false, neck: 0.15 });
  assert.deepEqual(fill.undone, { exposure: 0, canUndo: false, canRedo: true, neck: 0.15 });
  // After an undo the next change is a new step, not folded into the gesture that was running.
  assert.deepEqual(hook.undoEndsTheRunningGesture(), {
    after: { exposure: 0.2, canUndo: true, canRedo: false },
    back: { exposure: 0, canUndo: false, canRedo: true },
  });
});

// ---- pure pieces ---------------------------------------------------------------------------------------------------------

test("the reducer folds an update stream of one gesture id into a step and a reset into its own", () => {
  let history = createRecipeHistory(DEFAULT_RECIPE);
  for (const value of [0.1, 0.2, 0.3]) history = retouchHistoryReducer(history, { type: "update", next: () => exposure(value), gestureId: "g1" });
  history = recipeHistoryReducer(history, { type: "endGesture" });
  assert.equal(history.past.length, 1);
  history = retouchHistoryReducer(history, { type: "resetWith", make: (recipe) => resetKeepingFace(selectFace(recipe, 1)) });
  assert.equal(history.past.length, 2);
  assert.equal(history.present.face.selected, 1);
  history = retouchHistoryReducer(history, { type: "resetWith", make: (recipe) => resetKeepingFace(recipe) });
  assert.equal(history.past.length, 2, "resetting what is already reset adds nothing");
});

test("filling in pose boundaries or a mask snapshot returns the same recipe when there is nothing to fill", () => {
  const filled = withPoseBoundaries(DEFAULT_RECIPE, { neck: 0.15, waist: 0.55, feet: 0.95 });
  assert.notEqual(filled, DEFAULT_RECIPE);
  assert.equal(withPoseBoundaries(filled, { neck: 0.15, waist: 0.55, feet: 0.95 }), filled);
  const manual = { ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, manual: true } };
  assert.equal(withPoseBoundaries(manual, { neck: 0.15, waist: 0.55, feet: 0.95 }), manual, "a boundary the user moved stays");
  const snapshot = { data: new Uint8Array(4), presence: {} } as unknown as Parameters<typeof withSemanticSnapshot>[1];
  assert.equal(withSemanticSnapshot(DEFAULT_RECIPE, snapshot), DEFAULT_RECIPE);
  assert.equal(canUndoRecipe(createRecipeHistory(filled)), false);
});

// ---- wiring --------------------------------------------------------------------------------------------------------------

const source = (path: string) => readFileSync(path, "utf8");

test("the screen fills in values through amend, the panel hands its gesture to every drag, and the session still starts from a clean history", () => {
  const hook = source(`${RETOUCH}/useCanvasRetouch.ts`);
  assert.match(hook, /amend\(\(current\) => withSemanticSnapshot\(current, snapshot\)\)/);
  assert.match(hook, /amend\(\(current\) => withPoseBoundaries\(current, boundaries\)\)/);
  assert.match(hook, /clearHistory\(DEFAULT_RECIPE\)/, "a new image starts a fresh history");
  assert.match(hook, /resetWith\(resetRecipeKeepingFace\)/, "the reset button is one step that keeps the face");
  assert.match(hook, /useRetouchHistoryShortcuts\(open, \{ undo, redo \}\)/);
  assert.match(source(`${RETOUCH}/CanvasRetouchPanel.tsx`), /<RetouchGestureContext\.Provider value=\{retouch\.gesture\}>/);
  for (const file of ["FineRange.tsx", "HandleTrack.tsx", "CurveEditor.tsx", "LocalMaskOverlay.tsx"]) {
    assert.match(source(`${RETOUCH}/${file}`), /trackPointerGesture\(/, file);
  }
  for (const file of ["useRetouchBrushPointer.ts", "useRetouchSpotPointer.ts", "useLocalMaskPointer.ts"]) {
    const text = source(`${RETOUCH}/${file}`);
    assert.match(text, /gesture\.begin\(\)/, file);
    assert.match(text, /gesture\.end\(\)/, file);
  }
});
