import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { resetLeaveGuardForTests, runLeaveGuarded, setLeaveGuard } from "../ui/src/lib/leaveGuard.ts";
import { retouchLeaveDecision } from "../ui/src/lib/retouch/applyGuard.ts";
import { runStartedBetween, watchRunStart, type RunSource } from "../ui/src/lib/runStartWatch.ts";

/**
 * U4a: leaving a screen that holds unapplied photo edits asks first, in the app's own dialog, and the photo being edited is
 * the one the screen holds. U4b: folding the create inputs keeps the generate button, the fold toggle says whether it is open,
 * and a phone moves to the result only once a submit has really started.
 */

afterEach(() => resetLeaveGuardForTests());

const read = (path: string) => readFileSync(path, "utf8");

test("with no guard registered, leaving goes ahead without a question", async () => {
  let went = 0;
  assert.equal(await runLeaveGuarded(() => { went += 1; }), true);
  assert.equal(went, 1);
});

test("a guard that says no keeps the screen; a yes leaves", async () => {
  let answer = false;
  let asked = 0;
  setLeaveGuard(async () => { asked += 1; return answer; });
  let went = 0;
  assert.equal(await runLeaveGuarded(() => { went += 1; }), false);
  answer = true;
  assert.equal(await runLeaveGuarded(() => { went += 1; }), true);
  assert.equal(asked, 2);
  assert.equal(went, 1);
});

test("a second press while the question is open, a guard that throws, or one removed while asking do not leave", async () => {
  let release: (ok: boolean) => void = () => {};
  const remove = setLeaveGuard(() => new Promise<boolean>((resolve) => { release = resolve; }));
  let went = 0;
  const first = runLeaveGuarded(() => { went += 1; });
  assert.equal(await runLeaveGuarded(() => { went += 1; }), false, "the second press is refused while asking");
  remove();
  release(true);
  assert.equal(await first, false, "the screen went away while asking: nothing more happens");
  setLeaveGuard(async () => { throw new Error("boom"); });
  assert.equal(await runLeaveGuarded(() => { went += 1; }), false);
  assert.equal(went, 0);
});

test("removing a guard only removes it while it is still the registered one", async () => {
  const removeOld = setLeaveGuard(async () => false);
  setLeaveGuard(async () => false);
  removeOld();
  assert.equal(await runLeaveGuarded(() => {}), false, "the newer guard is still asked");
});

test("photo edit asks only when there are unapplied edits, never leaves mid-apply, and uses the app's dialog", async () => {
  const source = read("ui/src/components/photo-edit/PhotoEditEditor.tsx");
  assert.match(source, /setLeaveGuard\(\(\) => retouchLeaveDecision\(latest\.current, \(\) => askDiscard\("discardPhotoEdit"\)\)\)/);
  assert.match(source, /const leaveThen = \(go: \(\) => void\) => \(\) => void runLeaveGuarded\(go\);/);
  let asked = 0;
  const ask = async () => { asked += 1; return true; };
  assert.equal(await retouchLeaveDecision({ neutral: true, applying: false }, ask), true);
  assert.equal(await retouchLeaveDecision({ neutral: false, applying: true }, ask), false);
  assert.equal(asked, 0, "no question without unapplied edits or during an apply");
  assert.equal(await retouchLeaveDecision({ neutral: false, applying: false }, ask), true);
  assert.equal(asked, 1);
});

test("the canvas retouch asks before the canvas goes away with an unapplied recipe, and never mid-apply", () => {
  const source = read("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx");
  assert.match(source, /return retouchLeaveDecision\(\{ neutral: !open \|\| neutral, applying \}, \(\) => askDiscard\("discardPhotoEdit"\)\);/);
  assert.match(read("ui/src/components/classic/CreateHeader.tsx"), /onClick=\{\(\) => void runLeaveGuarded\(\(\) => openLibrary\("results"\)\)\}/, "the history button leaves the canvas too");
  assert.match(read("ui/src/components/classic/CreateOutput.tsx"), /onChange=\{next => void runLeaveGuarded\(\(\) => onView\(next\)\)\}/, "the presets view unmounts the canvas");
});

test("the rail and the settings button leave through the guard", () => {
  // The press of a rail item is one function (shell/railPress.ts) for the desktop rail and the phone's tab bar; NavRail itself never moves a screen.
  const rail = read("ui/src/components/NavRail.tsx");
  const press = read("ui/src/components/shell/railPress.ts");
  assert.match(press, /void navigateGuarded\(settingsOpen \? uiMode : "settings"\)/);
  assert.match(press, /void railNavigate\(item\.mode\)/, "a screen entry goes through the rail's guarded move, which also ends an edit session");
  assert.match(read("ui/src/lib/railNavigate.ts"), /runLeaveGuarded\(\(\) => \{ navigateTo\(target\); close\("leave"\); \}\)|navigateGuarded\(target\)/);
  assert.doesNotMatch(rail, /navigateTo\(/);
  const nav = read("ui/src/lib/navigate.ts");
  assert.match(nav, /return runLeaveGuarded\(\(\) => navigateTo\(target, section\)\);/);
});

test("the photo being edited is held by the screen, not read from the store's current image", () => {
  const workspace = read("ui/src/components/photo-edit/PhotoEditWorkspace.tsx");
  assert.match(workspace, /const \[photo, setPhoto\] = useState<GenerateItem \| null>\(sessionPhoto\);/);
  assert.match(workspace, /<PhotoEditEditor photo=\{photo\}/);
  assert.match(workspace, /const showEditor = photo !== null && hasPhoto;/, "a photo removed while edited still brings the picker back");
  const source = read("ui/src/components/photo-edit/usePhotoEditSource.ts");
  assert.doesNotMatch(source, /state\.currentImage/);
});

test("the create form has no fold toggle: the generate footer is outside the scrolling fields, and a phone has the form as a sheet", () => {
  const inputs = read("ui/src/components/classic/CreateInputs.tsx");
  assert.doesNotMatch(inputs, /aria-expanded=\{inputsOpen\}|<aside[^>]*hidden=/);
  const fieldsEnd = inputs.indexOf('<div className="create-workspace__submit">');
  assert.ok(fieldsEnd > inputs.indexOf('id="create-inputs-fields"'), "the footer is outside the scrolling fields");
  const css = read("ui/src/styles/create-workspace.css");
  assert.doesNotMatch(css, /\.create-workspace__fields\[hidden\]|\.create-workspace__inputs\[data-collapsed\]/);
});

const runs = (activeGenerations = 0, inFlight = 0, multimodePreviewFlightId: string | null = null): RunSource =>
  ({ activeGenerations, inFlight: Array.from({ length: inFlight }), multimodePreviewFlightId }) as unknown as RunSource;

function fakeStore(initial: RunSource) {
  let state = initial;
  const listeners = new Set<(state: RunSource) => void>();
  return {
    getState: () => state,
    subscribe(listener: (state: RunSource) => void) { listeners.add(listener); return () => listeners.delete(listener); },
    set(next: RunSource) { state = next; for (const listener of [...listeners]) listener(state); },
    get listening() { return listeners.size; },
  };
}

test("a new generation, in-flight entry or multimode preview counts as started; a finished one does not", () => {
  assert.equal(runStartedBetween({ activeGenerations: 1, inFlightCount: 1, multimodePreviewFlightId: null }, { activeGenerations: 2, inFlightCount: 1, multimodePreviewFlightId: null }), true);
  assert.equal(runStartedBetween({ activeGenerations: 0, inFlightCount: 0, multimodePreviewFlightId: null }, { activeGenerations: 0, inFlightCount: 1, multimodePreviewFlightId: null }), true);
  assert.equal(runStartedBetween({ activeGenerations: 0, inFlightCount: 0, multimodePreviewFlightId: null }, { activeGenerations: 0, inFlightCount: 0, multimodePreviewFlightId: "f1" }), true);
  assert.equal(runStartedBetween({ activeGenerations: 2, inFlightCount: 2, multimodePreviewFlightId: "f1" }, { activeGenerations: 1, inFlightCount: 1, multimodePreviewFlightId: "f1" }), false);
  assert.equal(runStartedBetween({ activeGenerations: 0, inFlightCount: 0, multimodePreviewFlightId: "f1" }, { activeGenerations: 0, inFlightCount: 0, multimodePreviewFlightId: null }), false);
});

test("a refused submit never reaches the reveal: the store changes but counts nothing new, then generate settles", () => {
  const store = fakeStore(runs());
  let revealed = 0;
  const stop = watchRunStart(store, () => { revealed += 1; });
  store.set(runs()); // a toast, a cancelled confirm: other fields change, the counts do not
  stop(); // generate settled without starting anything
  store.set(runs(1, 1)); // a later, unrelated start
  assert.equal(revealed, 0);
  assert.equal(store.listening, 0);
});

test("a submit that starts reveals exactly once and stops watching", () => {
  const store = fakeStore(runs(1));
  let revealed = 0;
  watchRunStart(store, () => { revealed += 1; });
  store.set(runs(2, 1));
  store.set(runs(3, 2));
  assert.equal(revealed, 1);
  assert.equal(store.listening, 0);
});

test("a count that rises while the app's confirm dialog is open is another run's, not this submit's", () => {
  const store = fakeStore(runs());
  let confirmOpen = true;
  let revealed = 0;
  watchRunStart(store, () => { revealed += 1; }, () => confirmOpen);
  store.set(runs(1, 1)); // a run found in the background while the plan is being confirmed
  assert.equal(revealed, 0);
  confirmOpen = false;
  store.set(runs(2, 2)); // this submit, started once the confirm closed
  assert.equal(revealed, 1);
});

test("a second press does not drop the watch of a submit still waiting to start", () => {
  const hook = read("ui/src/components/classic/useRevealOutput.ts");
  assert.doesNotMatch(hook, /watch\.current\?\.\(\);\n\s*const stopWatching/);
  assert.match(hook, /watches\.current\.add\(stop\);/);
  const store = fakeStore(runs());
  let first = 0;
  watchRunStart(store, () => { first += 1; });
  const stopSecond = watchRunStart(store, () => {});
  stopSecond(); // the second press was refused and its generate settled
  store.set(runs(1, 1));
  assert.equal(first, 1);
});
