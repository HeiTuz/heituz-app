import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { loadRealStorePage } from "./_realStorePage.ts";

const hooks: Plugin = {
  name: "library-hooks",
  setup(build) {
    build.onResolve({ filter: /^\.\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
    build.onResolve({ filter: /^react$/ }, (args) =>
      /\/(TrashWorkspace|useGallerySessions)\.tsx?$/.test(args.importer) ? { path: "hooks", namespace: "library" } : undefined);
    build.onResolve({ filter: /^library-hooks$/ }, () => ({ path: "hooks", namespace: "library" }));
    build.onLoad({ filter: /.*/, namespace: "library" }, () => ({ loader: "js", contents: `
      let slots = [], cursor = 0, effects = [], cleanups = [], dirty = true;
      export function useCallback(fn, deps) {
        const i = cursor++, old = slots[i];
        if (!old || deps.some((value, index) => value !== old.deps[index])) slots[i] = { fn, deps };
        return slots[i].fn;
      }
      export function useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; dirty = true; }];
      }
      export function useEffect(effect, deps) {
        const i = cursor++, old = slots[i];
        if (!old || deps.some((value, index) => value !== old[index])) {
          slots[i] = deps;
          effects.push(() => { cleanups[i]?.(); cleanups[i] = effect(); });
        }
      }
      export async function settle(render) {
        do {
          dirty = false; cursor = 0; render();
          const pending = effects; effects = [];
          pending.forEach(run => run());
          await new Promise(resolve => setImmediate(resolve));
        } while (dirty);
      }
      export function dispose() { cleanups.forEach(run => run?.()); }
    ` }));
  },
};

const setup = `
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { settle, dispose } from "library-hooks";
  export { dispose };
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
  } });
  const state = useAppStore.getState();
  const set = patch => Object.assign(state, typeof patch === "function" ? patch(state) : patch);
  Object.assign(useAppStore, { setState: set });
  const image = (filename, createdAt) => ({ filename, image: "/generated/" + filename, url: "/generated/" + filename, createdAt });
  const row = (filename, createdAt) => ({ filename, url: "/generated/" + filename, createdAt, sessionId: "s", kind: "imported", provider: "oauth" });
  const json = body => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  Object.assign(state, { history: [], historyLoadStatus: "idle", historyNextCursor: null, loadedHistoryRetainLimit: 500,
    currentImage: null, multimodeSequences: {}, multimodePreviewFlightId: null,
    showToast() {}, addHistoryItem(item) { state.history = [item, ...state.history.filter(h => h.filename !== item.filename)]; } });
`;

test("SET-02: the trash screen restores an older image without dropping loaded history or its cursor", async () => {
  const page = await loadUiModule<{ run(): Promise<{ names: string[]; cursor: unknown }>; dispose(): void }>(`
    ${setup}
    import { TrashWorkspace } from "./ui/src/components/library/TrashWorkspace";
    const old = { kind: "image", trashId: "fake-old", filename: "r-1.png", deletedAt: 4000, size: 1 };
    function button(node) {
      if (!node || typeof node !== "object") return null;
      // The trash row's buttons are the kit's Button now (a component element, not a native "button").
      if (typeof node.props?.onClick === "function" && node.props.children === "복원") return node;
      return [node.props?.children].flat(Infinity).map(button).find(Boolean);
    }
    export async function run() {
      state.history = [image("r-3.png", 3000)];
      state.historyNextCursor = null;
      let restored = false, tree;
      globalThis.fetch = async (url, init = {}) => {
        if (init.method === "POST") { restored = true; return json({ ok: true }); }
        if (String(url) === "/api/trash") return json({ items: restored ? [] : [old] });
        const since = Number(new URL(String(url), "http://app.invalid").searchParams.get("since") ?? 0);
        return json({ items: [row("r-3.png", 3000), row("r-1.png", 1000)].filter(item => item.createdAt > since), nextCursor: null });
      };
      await settle(() => { tree = TrashWorkspace(); });
      button(tree).props.onClick();
      await settle(() => { tree = TrashWorkspace(); });
      return { names: state.history.map(item => item.filename), cursor: state.historyNextCursor };
    }
  `, [hooks]);
  try {
    const result = await page.run();
    assert.deepEqual(result.names.slice().sort(), ["r-1.png", "r-3.png"]);
    assert.equal(result.cursor, null);
  } finally { page.dispose(); }
});

test("SET-03: mounted session groups receive single and batch Undo, including partial success, in their current scope", async () => {
  const page = await loadUiModule<{ run(batch: boolean, fail?: boolean): Promise<{ names: string[]; pending: string[]; scopes: string[] }>; dispose(): void }>(`
    ${setup}
    import { useGallerySessions } from "./ui/src/components/library/useGallerySessions";
    import { historyRemoval } from "./ui/src/lib/historyRemoval";
    import { restorePendingTrashImpl } from "./ui/src/store/storeHistoryImpl";
    let view;
    export async function run(batch, fail = false) {
      const names = batch ? ["a.png", "b.png", "c.png"] : ["a.png"];
      const server = new Set(names), scopes = [];
      globalThis.fetch = async (url, init = {}) => {
        if (init.method === "POST") {
          const name = String(url).split("/")[3];
          if (fail && name === "b.png") return new Response('{"error":"gone"}', { status: 500 });
          server.add(name); return json({ ok: true });
        }
        scopes.push(new URL(String(url), "http://app.invalid").searchParams.get("sessionId"));
        return json({ sessions: [{ sessionId: "s", items: [...server].map(name => row(name, 1000)) }], loose: [], total: server.size, nextCursor: null });
      };
      await settle(() => { view = useGallerySessions(false, "s"); });
      await settle(() => { view = useGallerySessions(true, "s"); });
      if (view.groups.flatMap(group => group.items).length !== names.length) throw new Error("session fixture did not load");
      server.clear(); historyRemoval.announce(names);
      await settle(() => { view = useGallerySessions(true, "s"); });
      const entries = names.map(filename => ({ filename, trashId: filename, item: image(filename, 1000) }));
      state.trashPending = { ...entries[0], ...(batch ? { batch: entries } : {}), expiresAt: Date.now() + 10000 };
      await restorePendingTrashImpl(set, () => state);
      await settle(() => { view = useGallerySessions(true, "s"); });
      return { names: view.groups.flatMap(group => group.items.map(item => item.filename)),
        pending: state.trashPending?.batch?.map(entry => entry.filename) ?? [], scopes };
    }
  `, [hooks]);
  try {
    assert.deepEqual((await page.run(false)).names, ["a.png"]);
    assert.deepEqual((await page.run(true)).names, ["a.png", "b.png", "c.png"]);
    const partial = await page.run(true, true);
    assert.deepEqual(partial.names, ["a.png"]);
    assert.deepEqual(partial.pending, ["b.png", "c.png"]);
    assert.ok(partial.scopes.every(scope => scope === "s"));
  } finally { page.dispose(); }
});

test("SET-04: refresh consumes all 501 new rows with one since boundary and preserves the older cursor", async () => {
  const page = await loadRealStorePage<{ run(older: boolean): Promise<{ names: string[]; cursor: unknown; since: string[] }> }>(`
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { refreshHistoryFromServer } from "./ui/src/store/storeHistoryRefresh";
    export async function run(older) {
      const known = { filename: "r-1.png", image: "/generated/r-1.png", createdAt: 1000 };
      useAppStore.setState({ history: [known], historyNextCursor: older ? { before: 500, beforeFilename: "older.png" } : null });
      const rows = Array.from({ length: 502 }, (_, index) => {
        const n = 502 - index;
        return { filename: "r-" + n + ".png", url: "/generated/r-" + n + ".png", createdAt: n * 1000, provider: "oauth" };
      });
      const since = [];
      globalThis.fetch = async url => {
        const query = new URL(String(url), "http://app.invalid").searchParams;
        since.push(query.get("since"));
        const eligible = rows.filter(item => item.createdAt > Number(query.get("since") ?? 0)
          && item.createdAt < Number(query.get("before") ?? Infinity));
        const items = eligible.slice(0, 500), last = items.at(-1);
        return new Response(JSON.stringify({ items, nextCursor: eligible.length > 500 ? { before: last.createdAt, beforeFilename: last.filename } : null }),
          { headers: { "content-type": "application/json" } });
      };
      await refreshHistoryFromServer(useAppStore.setState, useAppStore.getState);
      const state = useAppStore.getState();
      return { names: state.history.map(item => item.filename), cursor: state.historyNextCursor, since };
    }
  `);
  for (const older of [false, true]) {
    const result = await page.run(older);
    assert.deepEqual(result.names, Array.from({ length: 502 }, (_, index) => `r-${502 - index}.png`));
    assert.deepEqual(result.since, ["1000", "1000"]);
    assert.deepEqual(result.cursor, older ? { before: 500, beforeFilename: "older.png" } : null);
  }
});
