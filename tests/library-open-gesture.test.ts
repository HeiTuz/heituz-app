import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { createTileGesture, HOLD_MS, MOVE_SLOP, type GesturePointer } from "../ui/src/components/library/tileGesture.ts";

/**
 * How a thumbnail of the library's grid is opened (L4): a click only selects, a double click or Enter opens the viewer, a tap on
 * a phone opens it at once and a long press there selects. The gesture is a plain object with injected timers, so the long
 * press is tested by firing its timer, not by waiting. The library always opens on the grid, and nothing remembers the view.
 */

function harness(phone = false) {
  const log: string[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 1;
  const gesture = createTileGesture({
    onSelect: () => log.push("select"),
    onOpen: () => log.push("open"),
    openOnClick: () => phone,
    timers: { set: (run, ms) => { timers.set(next, { run, ms }); return next++; }, clear: (id) => { timers.delete(id); } },
  });
  const holdElapses = () => { for (const [id, timer] of [...timers]) { timers.delete(id); timer.run(); } };
  return { gesture, log, timers, holdElapses };
}

const finger = (x = 10, y = 10): GesturePointer => ({ pointerType: "touch", clientX: x, clientY: y });
const mouse = (x = 10, y = 10): GesturePointer => ({ pointerType: "mouse", clientX: x, clientY: y });

test("with a mouse one click only selects and the viewer opens on the double click", () => {
  const { gesture, log, timers } = harness();
  gesture.pointerDown(mouse());
  gesture.pointerUp();
  gesture.click();
  assert.deepEqual(log, ["select"], "a single click does not open the viewer");
  assert.equal(timers.size, 0, "a mouse press starts no long-press timer");
  gesture.click();
  gesture.doubleClick();
  assert.deepEqual(log, ["select", "select", "open"]);
});

test("Enter on a thumbnail opens the viewer and claims the key, Space is left to click and other keys are ignored", () => {
  const { gesture, log } = harness();
  assert.equal(gesture.key("Enter"), true, "the caller stops the key's own click");
  assert.deepEqual(log, ["open"]);
  assert.equal(gesture.key(" "), false);
  assert.equal(gesture.key("ArrowRight"), false);
  assert.deepEqual(log, ["open"]);
});

test("a tap with a finger opens the viewer at once, and a double tap is not a second gesture", () => {
  const { gesture, log } = harness();
  gesture.pointerDown(finger());
  gesture.pointerUp();
  gesture.click();
  assert.deepEqual(log, ["open"]);
  gesture.doubleClick();
  assert.deepEqual(log, ["open"], "touch ignores the double click the browser may still synthesize");
});

test("in the phone layout a click opens at once even from a mouse, but a double click does not open twice", () => {
  const { gesture, log } = harness(true);
  gesture.pointerDown(mouse());
  gesture.pointerUp();
  gesture.click();
  gesture.doubleClick();
  assert.deepEqual(log, ["open"]);
});

test("a long press selects without opening, and the click that follows the release is swallowed", () => {
  const { gesture, log, timers, holdElapses } = harness();
  gesture.pointerDown(finger());
  assert.deepEqual([...timers.values()].map((timer) => timer.ms), [HOLD_MS], "the press waits the hold time");
  holdElapses();
  assert.deepEqual(log, ["select"], "the thumbnail is selected while the finger is still down");
  gesture.pointerUp();
  gesture.click();
  assert.deepEqual(log, ["select"], "letting go does not turn the long press into a tap");
  gesture.pointerDown(finger());
  gesture.pointerUp();
  gesture.click();
  assert.deepEqual(log, ["select", "open"], "the next tap is an ordinary tap again");
});

test("a finger that moves while pressed is a scroll: no selection and no tap", () => {
  const { gesture, log, timers, holdElapses } = harness();
  gesture.pointerDown(finger(10, 10));
  gesture.pointerMove(finger(10 + MOVE_SLOP, 10));
  assert.equal(timers.size, 1, "a move inside the slop keeps the press alive");
  gesture.pointerMove(finger(10 + MOVE_SLOP + 1, 10));
  assert.equal(timers.size, 0, "a move past the slop drops the timer");
  holdElapses();
  assert.deepEqual(log, []);
  gesture.pointerCancel();
  assert.deepEqual(log, [], "the browser takes the touch over for scrolling");
});

test("lifting the finger before the hold time is a tap, not a selection", () => {
  const { gesture, log, timers } = harness();
  gesture.pointerDown(finger());
  gesture.pointerUp();
  assert.equal(timers.size, 0, "the timer is gone once the finger is up");
  gesture.click();
  assert.deepEqual(log, ["open"]);
});

test("a cancelled long press does not swallow the next click", () => {
  const { gesture, log, holdElapses } = harness();
  gesture.pointerDown(finger());
  holdElapses();
  gesture.pointerCancel();
  gesture.pointerDown(mouse());
  gesture.pointerUp();
  gesture.click();
  assert.deepEqual(log, ["select", "select"], "a mouse click after it is a plain selection again");
});

test("a click from the keyboard forgets an earlier touch: Space selects where a tap would have opened", () => {
  const { gesture, log } = harness();
  gesture.pointerDown(finger());
  gesture.pointerUp();
  gesture.click();
  gesture.click(true);
  assert.deepEqual(log, ["open", "select"]);
  assert.equal(gesture.touching(), false);
});

test("the long press knows it came from a finger, so the page can hold back the image menu and the drag", () => {
  const { gesture } = harness();
  assert.equal(gesture.touching(), false);
  gesture.pointerDown(finger());
  assert.equal(gesture.touching(), true);
  gesture.pointerDown(mouse());
  assert.equal(gesture.touching(), false);
});

test("the library opens on the grid whatever view was stored before, and the stored view is cleaned up", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    assert.equal(store.getState().libraryView, "grid", "a fresh store starts on the grid");
    f.storage.values.set("imggen2.libraryView", "viewer");
    f.runtime.retireLibraryView();
    assert.equal(f.storage.values.has("imggen2.libraryView"), false, "the stored view of an older build is removed");
    store.getState().setLibraryView("viewer");
    assert.equal(store.getState().libraryView, "viewer");
    assert.equal(f.storage.values.has("imggen2.libraryView"), false, "the view is not written anywhere any more");
  });
});

test("leaving the viewer for the grid asks the grid to hand the focus back to the thumbnail, once", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.getState().setLibraryView("viewer");
    assert.equal(store.getState().libraryFocusReturn, false);
    store.getState().closeLibraryViewer();
    assert.equal(store.getState().libraryView, "grid");
    assert.equal(store.getState().libraryFocusReturn, true);
    store.getState().settleLibraryFocus();
    assert.equal(store.getState().libraryFocusReturn, false);
    store.getState().setLibraryView("viewer");
    store.getState().setLibraryView("grid");
    assert.equal(store.getState().libraryFocusReturn, false, "the header switch keeps the focus on itself");
  });
});
