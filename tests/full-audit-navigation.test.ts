import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

const routeEntry = `
  import { useAppStore } from "./ui/src/store/useAppStore";
  export * from "./ui/src/lib/navigate.ts";
  export * from "./ui/src/lib/leaveGuard.ts";
  export const state = useAppStore.getState();
  Object.assign(state, { homeView: "start", libraryTab: "results",
    setUIMode(mode) { state.uiMode = mode; },
    openSettings() { state.settingsOpen = true; }, closeSettings() { state.settingsOpen = false; },
    setLibraryTab(tab) { state.libraryTab = tab; }, setHomeView(view) { state.homeView = view; },
  });
`;

test("C4 runtime address events respect refusal while initial restoration stays synchronous", async () => {
  const ui = await loadUiModule<{
    state: { uiMode: string };
    installRouteSync(): () => void;
    setLeaveGuard(guard: () => Promise<boolean>): () => void;
  }>(routeEntry);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = new URL("http://fixture.invalid/#create");
  const view = Object.assign(new EventTarget(), { location, history: {
    replaceState(_state: unknown, _title: string, hash: string) { location.hash = hash; },
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: view });
  let asked = 0;
  let allow = false;
  const remove = ui.setLeaveGuard(async () => { asked += 1; return allow; });
  const stop = ui.installRouteSync();
  try {
    assert.equal(ui.state.uiMode, "classic");
    assert.equal(asked, 0);
    for (const event of ["hashchange", "popstate"]) {
      location.hash = "#library";
      view.dispatchEvent(new Event(event));
      await new Promise<void>(resolve => queueMicrotask(resolve));
      assert.equal(ui.state.uiMode, "classic");
      assert.equal(location.hash, "#create");
    }
    assert.equal(asked, 2);
    allow = true;
    location.hash = "#library";
    view.dispatchEvent(new Event("hashchange"));
    await new Promise<void>(resolve => queueMicrotask(resolve));
    assert.equal(ui.state.uiMode, "library");
  } finally {
    stop(); remove();
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

const draftEntry = `${routeEntry}
    import assert from "node:assert/strict";
    import { navigateGuarded } from "./ui/src/lib/navigate.ts";
    import { setLeaveGuard } from "./ui/src/lib/leaveGuard.ts";
    import { useCanvasDraftAutosave } from "./ui/src/hooks/useCanvasDraftAutosave.ts";
    import { mount, unmount, states } from "react";
    import { writes, fail } from "draft-api";
    export async function run() {
      const previous = globalThis.window;
      const timers = new Map();
      const location = new URL("http://fixture.invalid/#create");
      globalThis.window = {
        location, history: { replaceState(_state, _title, hash) { location.hash = hash; } },
        setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); },
      };
      const payload = { paths: [{ id: "last-stroke" }], boxes: [], memos: [] };
      let saved = null;
      const annotations = { isDirty: true, hasAnnotations: true,
        toPayload: () => payload, markSaved(value) { saved = value; } };
      let remove;
      try {
        const draft = mount(() => useCanvasDraftAutosave(annotations, "original.png", true));
        assert.equal(timers.size, 1);
        if (!draft.flush) {
          unmount();
          assert.equal(writes.length, 0);
          throw new Error("C5 reproduced: leave cancels debounce without persisting last-stroke");
        }
        state.uiMode = "classic";
        remove = setLeaveGuard(() => draft.flush());
        assert.equal(await navigateGuarded("library"), true);
        assert.equal(state.uiMode, "library");
        assert.deepEqual(writes, [["original.png", payload]]);
        assert.equal(saved, payload);
        assert.equal(timers.size, 0);
        fail();
        saved = null;
        state.uiMode = "classic";
        assert.equal(await navigateGuarded("library"), false);
        assert.equal(state.uiMode, "classic");
        assert.equal(saved, null);
        assert.equal(states[0], "original.png");
      } finally { remove?.(); unmount(); globalThis.window = previous; }
    }
  `;

const draftPlugin: NonNullable<Parameters<typeof loadUiModule>[1]>[number] = {
    name: "draft-boundaries",
    setup(build) {
      build.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "draft" }));
      build.onResolve({ filter: /^(draft-api)$|\/lib\/api$/ }, () => ({ path: "api", namespace: "draft" }));
      build.onLoad({ filter: /.*/, namespace: "draft" }, ({ path }) => ({ loader: "js", contents: path === "api" ? `
        export const writes = []; let failed = false; export const fail = () => { failed = true; };
        export async function saveCanvasAnnotations(file, payload) {
          if (failed) throw new Error("synthetic save failure"); writes.push([file, payload]);
        }
        export const deleteCanvasAnnotations = file => saveCanvasAnnotations(file, null);
      ` : `
        export const states = []; let index = 0, effects = [], cleanups = [];
        export const useState = initial => {
          const slot = index++; if (!(slot in states)) states[slot] = initial;
          return [states[slot], value => { states[slot] = typeof value === "function" ? value(states[slot]) : value; }];
        };
        export const useRef = current => ({ current });
        export const useCallback = fn => fn;
        export const useEffect = fn => { effects.push(fn); };
        export function mount(fn) { index = 0; const value = fn(); cleanups = effects.map(fn => fn()); effects = []; return value; }
        export function unmount() { for (const fn of cleanups) fn?.(); cleanups = []; }
      ` }));
    },
  };

test("C5 leaving before debounce persists the current file and retains dirty work on failure", async () => {
  const ui = await loadUiModule<{ run(): Promise<void> }>(draftEntry, [draftPlugin]);
  await ui.run();
});
