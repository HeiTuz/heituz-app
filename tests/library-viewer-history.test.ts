import assert from "node:assert/strict";
import { test } from "node:test";
import { navigateBack } from "../desktop/lib/window-lifecycle.mjs";
import { createViewerHistory, type HistoryPort, type ViewerHistoryRead } from "../ui/src/lib/viewerHistory.ts";

/**
 * Back closes the library's viewer (L5). The controller owns one history entry per open viewer: it pushes the entry when the
 * viewer comes up, closes the viewer when Back leaves that entry, and takes the entry off again when the viewer is closed from
 * inside the app. `navigate.ts` is not involved: the entry keeps the address it was made at, so no hash event fires.
 */

interface Entry { state: unknown }

/** A browser history that can be walked by hand: `back()` is queued like the real one and delivered by `deliver()`. */
function fakeHistory(initial: unknown = null) {
  const entries: Entry[] = [{ state: initial }];
  let index = 0;
  let pending = 0;
  const log: string[] = [];
  const port: HistoryPort = {
    get state() { return entries[index]!.state; },
    pushState(state, _title, url) { log.push(`push${url === undefined ? "" : ` ${url}`}`); entries.splice(index + 1); entries.push({ state }); index += 1; },
    replaceState(state) { log.push("replace"); entries[index]!.state = state; },
    back() { log.push("back"); pending -= 1; },
  };
  return {
    port, log, entries,
    get index() { return index; },
    /** The browser takes the queued traversal (or an explicit `delta`, as Forward gives) and tells the page. */
    deliver(delta = pending) { index = Math.max(0, Math.min(entries.length - 1, index + delta)); pending = 0; },
  };
}

function harness(initial: unknown = null) {
  const history = fakeHistory(initial);
  const screen = { showing: false, hash: "#library", canReopen: true };
  const events: string[] = [];
  const controller = createViewerHistory({
    history: history.port,
    read: (): ViewerHistoryRead => ({ showing: screen.showing, screenHash: screen.hash, canReopen: screen.canReopen }),
    openViewer: () => { events.push("open"); screen.showing = true; },
    closeViewer: () => { events.push("close"); screen.showing = false; },
  });
  return { history, screen, events, controller };
}

test("opening the viewer pushes one entry at the same address, however often the screen is re-read", () => {
  const { history, screen, controller } = harness();
  controller.sync();
  assert.deepEqual(history.log, [], "nothing is pushed while the grid is up");
  screen.showing = true;
  controller.sync();
  controller.sync();
  assert.deepEqual(history.log, ["push"], "one entry, and no address passed so no hash event can fire");
  assert.equal(history.entries.length, 2);
});

test("Back from the viewer's entry closes the viewer and leaves the app where it was", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  history.deliver(-1);
  controller.popstate();
  assert.deepEqual(events, ["close"]);
  assert.equal(history.index, 0, "back to the grid's entry, still inside the app");
  controller.sync();
  assert.deepEqual(history.log, ["push"], "closing by Back does not call back() a second time");
});

test("the desktop back action traverses the viewer entry and closes only the viewer", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  const win = {
    isDestroyed: () => false,
    webContents: {
      getURL: () => "http://127.0.0.1:47333/#library",
      navigationHistory: {
        canGoBack: () => history.index > 0,
        goBack: () => { history.deliver(-1); controller.popstate(); },
      },
    },
  };
  assert.equal(navigateBack(win, "http://127.0.0.1:47333"), true);
  assert.deepEqual(events, ["close"]);
  assert.equal(history.index, 0);
  assert.equal(navigateBack(win, "http://127.0.0.1:47333"), false);
});

test("closing the viewer inside the app takes its entry off, and the traversal that follows does nothing", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  screen.showing = false;
  controller.sync();
  assert.deepEqual(history.log, ["push", "back"]);
  history.deliver();
  controller.popstate();
  assert.deepEqual(events, [], "the viewer is already closed: no second close, no reopen");
  screen.showing = true;
  controller.sync();
  assert.deepEqual(history.log, ["push", "back", "push"], "the next viewer gets an entry of its own");
});

test("a viewer that goes away because the screen changed leaves history alone", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  screen.showing = false;
  screen.hash = "#library/assets";
  controller.sync();
  assert.deepEqual(history.log, ["push"], "going back would drag the tab back to where the entry was made");
  history.deliver(-1);
  controller.popstate();
  assert.deepEqual(events, [], "and a later Back is the browser's, not the viewer's");
});

test("Back after the entry lost its marker still closes the viewer", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  history.port.replaceState(null, "", "#settings");
  history.deliver(-1);
  controller.popstate();
  assert.deepEqual(events, ["close"]);
});

test("Forward onto the viewer's entry brings the viewer back, and Back closes it again", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  history.deliver(-1);
  controller.popstate();
  history.deliver(1);
  controller.popstate();
  assert.deepEqual(events, ["close", "open"]);
  controller.sync();
  assert.deepEqual(history.log, ["push"], "the entry is reused, not pushed again");
  history.deliver(-1);
  controller.popstate();
  assert.deepEqual(events, ["close", "open", "close"]);
});

test("Forward onto the entry does not reopen a viewer that cannot show", () => {
  const { history, screen, events, controller } = harness();
  screen.showing = true;
  controller.sync();
  history.deliver(-1);
  controller.popstate();
  screen.canReopen = false;
  history.deliver(1);
  controller.popstate();
  assert.deepEqual(events, ["close"]);
  assert.equal(history.entries[history.index]!.state, null, "the entry is made ordinary so it cannot trap Back");
});

test("an entry the previous page load left behind is made ordinary at start", () => {
  const first = harness();
  first.screen.showing = true;
  first.controller.sync();
  const marked = first.history.entries[1]!.state;
  const { history, controller } = harness(marked);
  controller.start();
  assert.equal(history.entries[0]!.state, null);
  assert.deepEqual(history.log, ["replace"]);
});
