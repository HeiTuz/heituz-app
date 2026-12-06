import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

interface Fixture {
  select(name: string): void;
  remove(permanent: boolean): Promise<void>;
  finish(): void;
  dropNeighbor(): void;
  view(): { history: string[]; current: string | null; visible: string | null; saved: string | null };
}

function loadFixture(): Promise<{ fixture(): Fixture }> {
  return loadUiModule<{ fixture(): Fixture }>(`
      import { trashHistoryItemImpl, permanentlyDeleteHistoryItemImpl, selectHistoryImpl, removeFromHistoryImpl } from "./ui/src/store/storeHistoryImpl";
      import { loadSelectedFilename } from "./ui/src/store/storePersistence";
      import { selectCreateVisibleImage } from "./ui/src/store/createVisibleImage";
      export function fixture() {
        const storage = new Map();
        Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key),
        } });
        globalThis.window = { confirm: () => true };
        const items = ["a.png", "b.png", "c.png"].map((filename) =>
          ({ filename, image: "/generated/" + filename, prompt: filename, createdAt: 1 }));
        let state = { history: items, currentImage: null, createResultFilename: null, prompt: "", insertedPrompts: [],
          multimodeSequences: {}, multimodePreviewFlightId: null, trashPending: null, showToast() {} };
        const get = () => state;
        const set = (patch) => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; };
        let finish;
        const response = new Promise((resolve) => { finish = resolve; });
        globalThis.fetch = (url, init) => {
          if (init?.method !== "DELETE" || !["/api/history/a.png?to=app", "/api/history/a.png/permanent"].includes(url))
            throw new Error("Unexpected fixture request: " + url);
          return response;
        };
        return {
          select: (name) => selectHistoryImpl(items.find((item) => item.filename === name), set, get),
          remove: (permanent) => (permanent ? permanentlyDeleteHistoryItemImpl : trashHistoryItemImpl)(items[0], set, get),
          finish: () => finish(new Response(JSON.stringify({ ok: true, trash: "internal", trashId: "sh02-a" }),
            { headers: { "content-type": "application/json" } })),
          dropNeighbor: () => removeFromHistoryImpl("b.png", set, get),
          view: () => ({ history: state.history.map((item) => item.filename), current: state.currentImage?.filename ?? null,
            visible: selectCreateVisibleImage(state)?.filename ?? null, saved: loadSelectedFilename() }),
        };
      }
  `);
}

test("SH-02 delayed trash and permanent delete preserve the latest selection and choose the latest neighbour", async () => {
  const originals = ["fetch", "window", "localStorage"].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    const mod = await loadFixture();
    const observed = [];
    const expected = [];
    for (const permanent of [false, true]) {
      for (const scenario of ["select-c", "unchanged", "select-a", "drop-neighbor"]) {
        const f = mod.fixture();
        f.select(scenario === "select-a" ? "b.png" : "a.png");
        const pending = f.remove(permanent);
        if (scenario === "select-c") f.select("c.png");
        if (scenario === "select-a") f.select("a.png");
        if (scenario === "drop-neighbor") f.dropNeighbor();
        f.finish();
        await pending;
        const selected = scenario === "select-c" || scenario === "drop-neighbor" ? "c.png" : "b.png";
        observed.push({ permanent, scenario, ...f.view() });
        expected.push({ permanent, scenario, history: scenario === "drop-neighbor" ? ["c.png"] : ["b.png", "c.png"],
          current: selected, visible: selected, saved: selected });
      }
    }
    assert.deepEqual(observed, expected);
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
