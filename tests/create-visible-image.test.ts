import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";

// D1: the create screen draws, and generates from, only a result the user picked or made in this session.
type Fixture = JobTrackingUiFixture;
const item = (filename: string, createdAt: number, extra: Record<string, unknown> = {}) =>
  ({ image: `/generated/${filename}`, url: `/generated/${filename}`, filename, createdAt, ...extra });
const hasPage = (...items: ReturnType<typeof item>[]) => Response.json({ items, nextCursor: null });

function setup(f: Fixture) {
  const store = f.runtime.useAppStore;
  store.setState({ showToast() {}, startInFlightPolling() {}, history: [], currentImage: null, createResultFilename: null });
  const shown = () => f.runtime.selectCreateVisibleImage(store.getState())?.filename ?? null;
  return { store, shown };
}

async function hydrate(f: Fixture, ...items: ReturnType<typeof item>[]) {
  f.route("GET", "/api/history", () => hasPage(...items));
  f.runtime.useAppStore.getState().hydrateHistory();
  await f.runtime.whenHistoryHydrated();
}

test("the result restored at launch stays current but is not shown", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    await hydrate(f, item("new.png", 3), item("old.png", 2));
    assert.equal(store.getState().currentImage?.filename, "new.png");
    assert.equal(shown(), null);
  });
});

test("a saved selection restored at launch is not shown either", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    f.runtime.saveSelectedFilename("old.png");
    await hydrate(f, item("new.png", 3), item("old.png", 2));
    assert.equal(store.getState().currentImage?.filename, "old.png");
    assert.equal(shown(), null);
  });
});

test("picking, importing and finishing a generation each show the result; a result only added to the library does not", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    await hydrate(f, item("new.png", 3), item("old.png", 2));
    assert.equal(shown(), null);

    store.getState().selectHistory(store.getState().history[1]!);
    assert.equal(shown(), "old.png");

    f.route("POST", "/api/history/import-local", () => Response.json({ item: item("imported.png", 5) }));
    const file = new File([new Uint8Array([1, 2, 3])], "imported.png", { type: "image/png" });
    assert.equal((await store.getState().importLocalImageToHistory(file))?.filename, "imported.png");
    assert.equal(shown(), "imported.png");

    store.setState({ createResultFilename: null });
    assert.equal(shown(), null);
    await store.getState().addGeneratedHistoryItem(item("made.png", 6));
    assert.equal(shown(), "made.png");

    // A "talk to create" result goes to the library and nothing more: what the create screen shows stays what the user put there.
    const agent = item("agent.png", 7);
    store.getState().addHistoryItem(agent);
    assert.equal(store.getState().history[0]?.filename, "agent.png");
    assert.equal(shown(), "made.png");
    assert.equal(store.getState().currentImage?.filename, "made.png");
  });
});

test("a history sequence preview leaves no stale result behind it", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const first = item("seq-1.png", 4, { sequenceId: "seq" });
    store.setState({ history: [first, item("seq-2.png", 3, { sequenceId: "seq" })] });
    store.getState().selectHistory(first);
    assert.equal(shown(), "seq-1.png");
    store.getState().showHistorySequence("seq");
    assert.equal(store.getState().createResultFilename, null);
    assert.equal(shown(), null);
  });
});

test("after trashing the shown result a library refresh does not bring a result back", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const only = item("only.png", 1);
    store.setState({ history: [only] });
    store.getState().selectHistory(only);
    f.route("DELETE", "/api/history/only.png", () => Response.json({ ok: true, filename: "only.png" }));
    await store.getState().trashHistoryItem(only);
    assert.equal(store.getState().currentImage, null);
    assert.equal(shown(), null);

    f.route("GET", "/api/history", () => hasPage(item("other.png", 9)));
    await f.runtime.refreshHistoryFromServer(store.setState, store.getState);
    assert.equal(store.getState().currentImage?.filename, "other.png");
    assert.equal(shown(), null);
  });
});

test("trashing moves the mark along only when the trashed result was shown", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const [a, b, c] = [item("a.png", 3), item("b.png", 2), item("c.png", 1)];
    for (const name of ["a.png", "b.png"]) f.route("DELETE", `/api/history/${name}`, () => Response.json({ ok: true }));

    store.setState({ history: [a, b, c], currentImage: a, createResultFilename: "a.png" });
    await store.getState().trashHistoryItem(a);
    assert.equal(store.getState().currentImage?.filename, "b.png");
    assert.equal(shown(), "b.png", "the neighbour of a shown result is shown");

    store.setState({ history: [a, b, c], currentImage: a, createResultFilename: null });
    await store.getState().trashHistoryItem(a);
    assert.equal(store.getState().currentImage?.filename, "b.png");
    assert.equal(shown(), null, "the neighbour of a hidden result stays hidden");
  });
});

test("a canvas version resolves to its source result and the mark follows that file", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const source = item("source.png", 1);
    const version = item("source-v1.png", 2, { canvasVersion: true, canvasSourceFilename: "source.png" });
    store.setState({ history: [version, source] });
    store.getState().selectHistory(version);
    assert.equal(store.getState().currentImage?.filename, "source.png");
    assert.equal(store.getState().createResultFilename, "source.png");
    assert.equal(shown(), "source.png");
  });
});

test("a restored in-flight job that finishes shows its result, while an unrelated new result stays hidden", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const old = item("old.png", 100);
    store.setState({ history: [old], currentImage: old, createResultFilename: null,
      inFlight: [{ id: "req-1", prompt: "p", startedAt: 999_999, kind: "classic" }], activeGenerations: 1 });
    f.route("GET", "/api/inflight", () => Response.json({ jobs: [], terminalJobs: [] }));
    f.route("GET", "/api/history", () => hasPage(
      item("stranger.png", 300, { requestId: "someone-else" }),
      item("mine.png", 200, { requestId: "req-1" }),
    ));
    f.runtime.startInFlightPollingImpl(store.setState, store.getState);
    const timer = [...f.timers].find(([, value]) => value.kind === "interval")!;
    await f.track(f.runTimer(timer[0]));
    assert.equal(store.getState().currentImage?.filename, "mine.png");
    assert.equal(shown(), "mine.png");
    assert.equal(store.getState().history[0]?.filename, "stranger.png");
  });
});

test("an in-flight result does not replace a result the user is looking at", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const picked = item("picked.png", 100);
    store.setState({ history: [picked], currentImage: picked, createResultFilename: "picked.png",
      inFlight: [{ id: "req-2", prompt: "p", startedAt: 999_999, kind: "classic" }], activeGenerations: 1 });
    f.route("GET", "/api/inflight", () => Response.json({ jobs: [], terminalJobs: [] }));
    f.route("GET", "/api/history", () => hasPage(item("done.png", 200, { requestId: "req-2" })));
    f.runtime.startInFlightPollingImpl(store.setState, store.getState);
    const timer = [...f.timers].find(([, value]) => value.kind === "interval")!;
    await f.track(f.runTimer(timer[0]));
    assert.equal(shown(), "picked.png");
    assert.equal(store.getState().history[0]?.filename, "done.png");
  });
});

test("a result made without a filename is still shown, keyed like the history keys it", async () => {
  await withJobTrackingUi(async (f) => {
    const { store } = setup(f);
    const unnamed = { image: "data:image/png;base64,AAAA", filename: null, createdAt: 400 };
    await f.runtime.addHistory(unnamed, store.setState, store.getState, { autoSelectStartedAt: 1 });
    assert.equal(f.runtime.selectCreateVisibleImage(store.getState())?.image, unnamed.image);
    store.setState({ currentImage: item("other.png", 500) });
    assert.equal(f.runtime.selectCreateVisibleImage(store.getState()), null);
  });
});

test("asset generation makes its result current without showing it in the create screen", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    const picked = item("picked.png", 100);
    store.setState({ history: [picked], currentImage: picked, createResultFilename: "picked.png" });
    assert.equal(shown(), "picked.png");
    await f.runtime.addHistory(item("asset.png", 200), store.setState, store.getState, { autoSelectStartedAt: 1, showInCreate: false });
    assert.equal(store.getState().currentImage?.filename, "asset.png");
    assert.equal(shown(), null);
    await f.runtime.addHistory(item("made.png", 300), store.setState, store.getState, { autoSelectStartedAt: 1 });
    assert.equal(shown(), "made.png");
    const source = readFileSync("ui/src/store/storeAssetGenImpl.ts", "utf8");
    assert.equal(source.match(/addHistory\(item, set, get, \{[^}]*showInCreate: false/g)?.length, 2, "both the image and the video path opt out");
  });
});

test("an asset generation that finishes through the poll is not the create screen's result", async () => {
  await withJobTrackingUi(async (f) => {
    const { store, shown } = setup(f);
    store.setState({ inFlight: [{ id: `${f.runtime.ASSET_GEN_FLIGHT_PREFIX}1_abcde`, prompt: "p", startedAt: 999_999 }], activeGenerations: 1 });
    f.route("GET", "/api/inflight", () => Response.json({ jobs: [], terminalJobs: [] }));
    f.route("GET", "/api/history", () => hasPage(item("asset.png", 200, { requestId: `${f.runtime.ASSET_GEN_FLIGHT_PREFIX}1_abcde` })));
    f.runtime.startInFlightPollingImpl(store.setState, store.getState);
    const timer = [...f.timers].find(([, value]) => value.kind === "interval")!;
    await f.track(f.runTimer(timer[0]));
    assert.equal(store.getState().history[0]?.filename, "asset.png");
    assert.equal(shown(), null);
  });
});

test("with nothing shown the reference shortcut does not take the hidden result", async () => {
  await withJobTrackingUi(async (f) => {
    const { store } = setup(f);
    const hidden = item("hidden.png", 100);
    store.setState({ history: [hidden], currentImage: hidden, createResultFilename: null, trayItems: [] });
    const toasts: string[] = [];
    store.setState({ showToast: (message: string) => { toasts.push(message); } });
    await store.getState().useCurrentAsReference();
    assert.equal(toasts.length, 1, "the shortcut answers that there is no current image");
    assert.equal(store.getState().trayItems.length, 0);
  });
});

test("the create screen reads its result through the selector", () => {
  for (const path of [
    "ui/src/components/classic/CreateWorkspace.tsx", "ui/src/components/Canvas.tsx", "ui/src/components/ResultActions.tsx",
    "ui/src/components/composer/PromptComposerToolbar.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /useAppStore\(selectCreateVisibleImage\)/, path);
    assert.doesNotMatch(source, /useAppStore\(\(?s\)? => s\.currentImage\)/, path);
  }
});
