import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { reactStub } from "./panelHooksStub.ts";
import {
  CLICK_AFTER_RELEASE_MS, COMPARE_HOLD_MS, INITIAL_COMPARE, compareReducer, isAnsweredClick, showsOriginal, type CompareEvent, type CompareState,
} from "../ui/src/components/canvas-mode/retouch/retouchCompare.ts";

/** Plays events from the initial state and returns what the screen would show after each of them. */
function play(events: CompareEvent[], from: CompareState = INITIAL_COMPARE) {
  const shown: { original: boolean; pinned: boolean }[] = [];
  let state = from;
  for (const event of events) {
    state = compareReducer(state, event);
    shown.push({ original: showsOriginal(state), pinned: state.pinned });
  }
  return { state, shown };
}
const press = (source: "pointer" | "key" | "backslash", at: number): CompareEvent => ({ type: "press", source, at });
const release = (source: "pointer" | "key" | "backslash", at: number): CompareEvent => ({ type: "release", source, at });

describe("compare with the original: the press state machine", () => {
  it("a short click pins the original on, and another short click turns it off", () => {
    const { shown } = play([press("pointer", 1000), release("pointer", 1000 + COMPARE_HOLD_MS - 1), press("pointer", 5000), release("pointer", 5050)]);
    assert.deepEqual(shown, [
      { original: true, pinned: false }, { original: true, pinned: true },
      { original: true, pinned: true }, { original: false, pinned: false },
    ]);
  });

  it("a long press shows the original only while it is held", () => {
    const { shown } = play([press("pointer", 1000), release("pointer", 1000 + COMPARE_HOLD_MS)]);
    assert.deepEqual(shown, [{ original: true, pinned: false }, { original: false, pinned: false }]);
  });

  it("a long press while pinned leaves it pinned", () => {
    const { shown } = play([press("pointer", 0), release("pointer", 10), press("pointer", 1000), release("pointer", 2000)]);
    assert.deepEqual(shown.at(-1), { original: true, pinned: true });
  });

  it("Space and Enter behave like the pointer, and key repeat is not a second press", () => {
    const click = play([press("key", 0), press("key", 30), press("key", 60), release("key", 80)]);
    assert.deepEqual(click.shown.at(-1), { original: true, pinned: true });
    const hold = play([press("key", 0), press("key", 400), release("key", 800)]);
    assert.deepEqual(hold.shown.at(-1), { original: false, pinned: false });
  });

  it("the backslash key only holds: it shows while down and never pins, however short", () => {
    const { shown } = play([press("backslash", 0), release("backslash", 5)]);
    assert.deepEqual(shown, [{ original: true, pinned: false }, { original: false, pinned: false }]);
  });

  it("losing focus ends a hold but keeps a pin; closing the panel clears both", () => {
    const held = play([press("pointer", 0), { type: "cancel" }, release("pointer", 10)]);
    assert.deepEqual(held.shown, [{ original: true, pinned: false }, { original: false, pinned: false }, { original: false, pinned: false }]);
    const pinned = play([press("pointer", 0), release("pointer", 10), { type: "cancel" }]);
    assert.deepEqual(pinned.shown.at(-1), { original: true, pinned: true });
    assert.equal(play([press("pointer", 0), release("pointer", 10), press("backslash", 20), { type: "close" }]).state, INITIAL_COMPARE);
  });

  it("an event that changes nothing returns the same state", () => {
    assert.equal(compareReducer(INITIAL_COMPARE, release("pointer", 5)), INITIAL_COMPARE);
    assert.equal(compareReducer(INITIAL_COMPARE, { type: "cancel" }), INITIAL_COMPARE);
    assert.equal(compareReducer(INITIAL_COMPARE, { type: "close" }), INITIAL_COMPARE);
  });
});

const HOOK = `
  import { begin, reset, commit, unmount } from "hooks-stub-control";
  import { useRetouchCompare } from "./ui/src/components/canvas-mode/retouch/useRetouchCompare";
  class FakeElement { constructor(tagName, extra = {}) { this.tagName = tagName; this.isContentEditable = false; Object.assign(this, extra); } }
  globalThis.HTMLElement = FakeElement;
  export function session() {
    reset();
    const listeners = new Map();
    globalThis.window = {
      addEventListener: (name, fn) => listeners.set(name, fn),
      removeEventListener: (name) => listeners.delete(name),
    };
    let open = true;
    const read = () => { begin(); const hook = useRetouchCompare(open); commit(); return hook; };
    const key = (name, key, target = null, at = 0) => listeners.get(name)?.({ key, target, timeStamp: at });
    read();
    const out = [];
    const sample = (label) => out.push([label, read().showOriginal]);
    key("keydown", "\\\\", null, 0); sample("backslash down");
    key("keyup", "\\\\", null, 5); sample("backslash up");
    key("keydown", "\\\\", new FakeElement("INPUT", { type: "text" })); sample("typing a backslash");
    key("keydown", "\\\\", new FakeElement("INPUT", { type: "range" })); sample("on a range");
    listeners.get("blur")(); sample("window blur");
    key("keydown", "\\\\"); sample("held again");
    open = false; read(); sample("panel closed");
    return { out, listeners: [...listeners.keys()] };
  }`;

test("the compare hook holds on the backslash key outside text fields, lets go on window blur, and closes with the panel", async () => {
  const module = await loadUiModule<{ session(): { out: [string, boolean][]; listeners: string[] } }>(HOOK, [reactStub(["useRetouchCompare.ts"])]);
  const { out, listeners } = module.session();
  assert.deepEqual(out, [
    ["backslash down", true], ["backslash up", false], ["typing a backslash", false], ["on a range", true],
    ["window blur", false], ["held again", true], ["panel closed", false],
  ]);
  assert.deepEqual(listeners, [], "the listeners go with the panel");
});

test("the button feeds the state machine with event timestamps and lets go on blur", () => {
  const bar = readFileSync("ui/src/components/canvas-mode/retouch/RetouchViewBar.tsx", "utf8");
  assert.match(bar, /aria-pressed=\{originalPinned\}/);
  assert.match(bar, /pressOriginal\("pointer", event\.timeStamp\)/);
  assert.match(bar, /release\("pointer", event\.timeStamp\)/);
  assert.match(bar, /releaseOriginal\(source, at\)/);
  assert.match(bar, /pressOriginal\("key", event\.timeStamp\)/);
  assert.match(bar, /onClick=\{\(event\) => \{ if \(!isAnsweredClick\(releasedAt\.current, event\.timeStamp\)\) activateOriginal\(\); \}\}/, "a click nobody pressed for is an activation");
  assert.match(bar, /onBlur=\{cancelOriginal\}/);
  assert.doesNotMatch(bar, /Date\.now|performance\.now/, "no clock: the event time decides click or hold");
});

describe("compare with the original: a click that no press led to (assistive technology)", () => {
  it("pins the original on and off like a short press, and leaves a hold or a cancel alone", () => {
    const { shown } = play([{ type: "activate" }, { type: "activate" }]);
    assert.deepEqual(shown, [{ original: true, pinned: true }, { original: false, pinned: false }]);
    assert.equal(play([press("pointer", 0), { type: "activate" }]).state.pressedAt, 0, "a press under way is not ended by it");
  });
  it("tells the click that follows a press's own release from one with nothing before it", () => {
    assert.equal(isAnsweredClick(1000, 1000), true, "the click of a mouse up comes with the release");
    assert.equal(isAnsweredClick(1000, 1000 + CLICK_AFTER_RELEASE_MS - 1), true);
    assert.equal(isAnsweredClick(1000, 1000 + CLICK_AFTER_RELEASE_MS), false);
    assert.equal(isAnsweredClick(null, 1000), false, "no press before it: an activation");
    assert.equal(isAnsweredClick(2000, 1000), false, "a release after the click is not its release");
  });
});
