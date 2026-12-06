import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { deleteIntent } from "../ui/src/components/library/deleteKeys.ts";
import { escapeLeavesSelect, isTrashable, neighbourKey, selectableKeys, toggleKey } from "../ui/src/components/library/selectModel.ts";

/**
 * Deleting from the library: the keys (Delete, Backspace, Shift), the Undo after a trash (one image and a whole batch), the
 * app's own question before a permanent delete, and Select mode with its bulk trash. The store functions run against a fake
 * server (a stand-in for fetch) and a plain state object; the components are drawn to markup.
 */

const keyEvent = (key: string, extra: Record<string, unknown> = {}, target: unknown = { tagName: "BUTTON" }) =>
  ({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, target, ...extra }) as Parameters<typeof deleteIntent>[0];

test("Delete and Backspace ask for the trash, Shift asks for a permanent delete, other keys and chords ask for nothing", () => {
  assert.equal(deleteIntent(keyEvent("Delete")), "trash");
  assert.equal(deleteIntent(keyEvent("Backspace")), "trash");
  assert.equal(deleteIntent(keyEvent("Delete", { shiftKey: true })), "permanent");
  assert.equal(deleteIntent(keyEvent("Backspace", { shiftKey: true })), "permanent");
  assert.equal(deleteIntent(keyEvent("a")), null);
  assert.equal(deleteIntent(keyEvent("Delete", { metaKey: true })), null);
  assert.equal(deleteIntent(keyEvent("Delete", { ctrlKey: true })), null);
  assert.equal(deleteIntent(keyEvent("Delete", { altKey: true })), null);
});

test("Delete and Backspace never act while typing in an input, a textarea, a select or a contenteditable", () => {
  for (const target of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
    assert.equal(deleteIntent(keyEvent("Delete", {}, target)), null, JSON.stringify(target));
    assert.equal(deleteIntent(keyEvent("Backspace", { shiftKey: true }, target)), null, JSON.stringify(target));
  }
  assert.equal(deleteIntent(keyEvent("Delete", {}, null)), "trash", "nothing focused: the key counts");
});

const item = (name: string, extra: Record<string, unknown> = {}) => ({ image: `/generated/${name}`, filename: name, createdAt: 1, prompt: name, ...extra }) as never;

test("select mode picks only real files, toggles without touching the old set and finds the neighbour that stays", () => {
  const list = [item("a.png"), item("b.png"), item("no-file", { filename: undefined }), item("c.png", { canvasVersion: 2 })];
  assert.deepEqual(list.map(isTrashable), [true, true, false, false]);
  assert.equal(selectableKeys(list).length, 2);
  const none = new Set<string>();
  const one = toggleKey(none, "a");
  assert.deepEqual([...none], [], "the old set is unchanged");
  assert.deepEqual([...one], ["a"]);
  assert.deepEqual([...toggleKey(one, "a")], []);
  assert.equal(neighbourKey(["a", "b", "c", "d"], new Set(["b"])), "c", "the next one");
  assert.equal(neighbourKey(["a", "b", "c", "d"], new Set(["d"])), "c", "the last goes: the one before");
  assert.equal(neighbourKey(["a", "b", "c", "d"], new Set(["b", "c"])), "d", "a batch skips its own members");
  assert.equal(neighbourKey(["a", "b"], new Set(["a", "b"])), null, "nothing stays");
  assert.equal(neighbourKey(["a", "b"], new Set(["x"])), null, "nothing removed from this list");
});

test("Escape leaves select mode unless something took the key or a dialog is open", () => {
  const inDialog = { closest: (selector: string) => (selector.includes("dialog") ? {} : null) };
  assert.equal(escapeLeavesSelect({ key: "Escape", defaultPrevented: false, target: { closest: () => null } as never }), true);
  assert.equal(escapeLeavesSelect({ key: "Escape", defaultPrevented: false, target: null }), true);
  assert.equal(escapeLeavesSelect({ key: "Escape", defaultPrevented: true, target: null }), false);
  assert.equal(escapeLeavesSelect({ key: "Escape", defaultPrevented: false, target: inDialog as never }), false);
  assert.equal(escapeLeavesSelect({ key: "a", defaultPrevented: false, target: null }), false);
});

interface FakeStore {
  state: Record<string, any>;
  set(patch: unknown): void;
  get(): Record<string, any>;
}
interface StoreModule {
  fake(history: unknown[]): FakeStore;
  server: { calls: string[]; trash: "internal" | "system"; failRestore: boolean; failRestoreOf: string | null };
  trashOne(store: FakeStore, item: unknown): Promise<void>;
  trashMany(store: FakeStore, items: unknown[]): Promise<void>;
  undo(store: FakeStore): Promise<void>;
}

async function loadStore(): Promise<StoreModule> {
  return loadUiModule<StoreModule>(`
    import { trashHistoryItemImpl, restorePendingTrashImpl } from "./ui/src/store/storeHistoryImpl";
    import { trashHistoryItemsImpl } from "./ui/src/store/storeHistoryBatchImpl";
    export const server = { calls: [], trash: "internal", failRestore: false, failRestoreOf: null };
    globalThis.fetch = async (url, init = {}) => {
      const method = init.method ?? "GET";
      server.calls.push(method + " " + url);
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const trashed = /^\\/api\\/history\\/([^/?]+)\\?to=app$/.exec(url);
      if (method === "DELETE" && trashed) {
        return json({ ok: true, filename: decodeURIComponent(trashed[1]), trash: server.trash, undoableInApp: false,
          trashId: server.trash === "internal" ? "tid-" + decodeURIComponent(trashed[1]) : undefined, sessionsTouched: 0, nodesTouched: 0 });
      }
      if (method === "POST" && /^\\/api\\/trash\\/[^/]+\\/restore$/.test(url)) return server.failRestore || url.includes("/" + server.failRestoreOf + "/") ? json({ error: "gone" }, 500) : json({ ok: true });
      return json({ error: "unexpected " + method + " " + url }, 500);
    };
    export const fake = (history) => {
      const state = { history, currentImage: null, createResultFilename: null, trashPending: null, multimodeSequences: {}, multimodePreviewFlightId: null,
        toasts: [], showToast: (message, isError) => { state.toasts.push({ message, isError: Boolean(isError) }); },
        addHistoryItem: (item) => { state.history = [item, ...state.history.filter((h) => h.filename !== item.filename)]; } };
      return { state, set: (patch) => Object.assign(state, typeof patch === "function" ? patch(state) : patch), get: () => state };
    };
    export const trashOne = (store, item) => trashHistoryItemImpl(item, store.set, store.get);
    export const trashMany = (store, items) => trashHistoryItemsImpl(items, store.set, store.get);
    export const undo = (store) => restorePendingTrashImpl(store.set, store.get);`);
}

test("trashing an image offers Undo, and Undo restores it through the trash screen's route and leaves no trash entry behind", async () => {
  const mod = await loadStore();
  const a = item("a.png"), b = item("b.png");
  const store = mod.fake([a, b]);
  await mod.trashOne(store, a);
  assert.equal(store.state.trashPending?.filename, "a.png");
  assert.equal(store.state.trashPending?.trashId, "tid-a.png");
  assert.ok(store.state.trashPending.expiresAt > Date.now(), "the offer has a deadline in the future");
  assert.deepEqual(store.state.history.map((h: { filename: string }) => h.filename), ["b.png"]);
  assert.deepEqual(store.state.toasts, [], "the Undo toast is the notice: no second toast");
  await mod.undo(store);
  assert.ok(mod.server.calls.includes("POST /api/trash/tid-a.png/restore"), "the same route the trash screen restores through");
  assert.ok(!mod.server.calls.some((call) => /^POST \/api\/history\/.*\/restore$/.test(call)), "not the history route that leaves the trash entry");
  assert.deepEqual(store.state.history.map((h: { filename: string }) => h.filename).sort(), ["a.png", "b.png"]);
  assert.equal(store.state.trashPending, null);
});

test("a failed Undo keeps the offer and says so; a delete to the system trash has nothing to undo", async () => {
  const mod = await loadStore();
  const store = mod.fake([item("a.png"), item("b.png")]);
  await mod.trashOne(store, item("a.png"));
  mod.server.failRestore = true;
  await mod.undo(store);
  assert.ok(store.state.trashPending, "the offer stays");
  assert.equal(store.state.toasts.at(-1)?.isError, true);
  mod.server.failRestore = false;
  mod.server.trash = "system";
  await mod.trashOne(store, item("b.png"));
  assert.equal(store.state.trashPending, null);
  assert.match(store.state.toasts.at(-1)?.message ?? "", /b\.png/, "the plain notice is kept for it");
});

test("trashing several at once offers one Undo that brings all of them back", async () => {
  const mod = await loadStore();
  const list = [item("a.png"), item("b.png"), item("c.png"), item("d.png")];
  const store = mod.fake(list);
  await mod.trashMany(store, [list[0], list[2], list[3]]);
  const pending = store.state.trashPending;
  assert.equal(pending?.batch?.length, 3);
  assert.deepEqual(pending.batch.map((e: { trashId: string }) => e.trashId), ["tid-a.png", "tid-c.png", "tid-d.png"]);
  assert.deepEqual(store.state.history.map((h: { filename: string }) => h.filename), ["b.png"]);
  assert.deepEqual(store.state.toasts, [], "one Undo toast, no per-image toasts");
  await mod.undo(store);
  const restores = mod.server.calls.filter((call) => /^POST \/api\/trash\/.*\/restore$/.test(call));
  assert.deepEqual(restores, ["POST /api/trash/tid-a.png/restore", "POST /api/trash/tid-c.png/restore", "POST /api/trash/tid-d.png/restore"]);
  assert.equal(store.state.history.length, 4);
  assert.equal(store.state.trashPending, null);
});

test("a batch Undo that fails halfway keeps what came back and offers only the rest", async () => {
  const mod = await loadStore();
  const list = [item("a.png"), item("b.png"), item("c.png")];
  const store = mod.fake(list);
  await mod.trashMany(store, list);
  mod.server.failRestoreOf = "tid-b.png";
  await mod.undo(store);
  assert.deepEqual(store.state.history.map((h: { filename: string }) => h.filename), ["a.png"]);
  assert.deepEqual(store.state.trashPending.batch.map((e: { trashId: string }) => e.trashId), ["tid-b.png", "tid-c.png"]);
  assert.equal(store.state.toasts.at(-1)?.isError, true);
  mod.server.failRestoreOf = null;
  await mod.undo(store);
  assert.equal(store.state.history.length, 3);
  assert.equal(store.state.trashPending, null);
});

interface UiModule {
  state: Record<string, any>;
  captured: { current: any };
  host: { attach(): () => void; current(): { kind: string; subject: string } | null; settle(ok: boolean): void; grant(name: string): boolean };
  confirm(name: string): Promise<boolean>;
  renderKeys(): void;
  renderDelete(results: unknown): void;
  tile(select: unknown): string;
  bar(results: unknown): string;
  header(results: unknown): string;
  manage(): string;
}

const relativeStore: Plugin = {
  name: "relative-store",
  setup(build) { build.onResolve({ filter: /^\.\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" })); },
};

async function loadUi(): Promise<UiModule> {
  return loadUiModule<UiModule>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { attachConfirmHost, currentConfirm, settleConfirm } from "./ui/src/lib/confirmQueue";
    import { confirmPermanentDelete, consumePermanentDeleteGrant } from "./ui/src/lib/permanentDeleteConfirm";
    import { permanentDeleteDialog } from "./ui/src/lib/manageDialogModel";
    import { ManageContent } from "./ui/src/components/run-plan/ManageContent";
    import { useViewerKeys } from "./ui/src/components/library/useViewerKeys";
    import { useLibraryDelete } from "./ui/src/components/library/useLibraryDelete";
    import { SelectBar } from "./ui/src/components/library/SelectBar";
    import { ResultsHeader } from "./ui/src/components/library/ResultsHeader";
    import { GalleryImageTile } from "./ui/src/components/GalleryImageTile";
    globalThis.HTMLElement = class {};
    globalThis.window = { requestAnimationFrame: (run) => run(), addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
    export const state = useAppStore.getState();
    Object.assign(state, { libraryView: "grid", libraryPanels: { nav: true, info: false }, setLibraryView() {}, setLibraryPanel() {}, history: [] });
    export const captured = { current: null };
    export const host = { attach: attachConfirmHost, current: currentConfirm, settle: settleConfirm, grant: consumePermanentDeleteGrant };
    export const confirm = confirmPermanentDelete;
    const Probe = ({ viewer, results }) => {
      captured.current = viewer ? useViewerKeys(true, captured.move, captured.exit, captured.onDelete) : useLibraryDelete(results);
      return null;
    };
    export const renderKeys = () => renderToStaticMarkup(createElement(Probe, { viewer: true }));
    export const renderDelete = (results) => renderToStaticMarkup(createElement(Probe, { viewer: false, results }));
    const noop = () => {};
    export const tile = (select) => renderToStaticMarkup(createElement(GalleryImageTile, {
      item: { image: "/generated/a.png", filename: "a.png", prompt: "a", createdAt: 1 }, active: false, itemRef: noop, onSelect: noop, onOpen: noop,
      onDelete: noop, select, t: (key) => key }));
    export const bar = (results) => renderToStaticMarkup(createElement(SelectBar, { results }));
    export const header = (results) => renderToStaticMarkup(createElement(ResultsHeader, { results }));
    export const manage = () => renderToStaticMarkup(createElement(ManageContent, { model: permanentDeleteDialog("a.png"), onSettle: noop }));`, [relativeStore]);
}

function fakeEvent(key: string, target: unknown, extra: Record<string, unknown> = {}) {
  const event = { key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, target, currentTarget: target, defaultPrevented: false, ...extra };
  return Object.assign(event, { preventDefault() { event.defaultPrevented = true; } });
}

test("in the viewer Delete trashes the viewed result, Shift+Delete asks to delete for good, and a text field keeps the key", async () => {
  const ui = await loadUi();
  const calls: string[] = [];
  ui.captured.current = null;
  Object.assign(ui.captured, { move: () => undefined, exit: () => undefined, onDelete: (intent: string) => calls.push(intent) });
  ui.renderKeys();
  const handler = ui.captured.current as (event: unknown) => void;
  const stage = { tagName: "DIV", isContentEditable: false };
  handler(fakeEvent("Delete", stage));
  handler(fakeEvent("Backspace", stage));
  handler(fakeEvent("Delete", stage, { shiftKey: true }));
  assert.deepEqual(calls, ["trash", "trash", "permanent"]);
  const typing = Object.assign(new (globalThis as any).HTMLElement(), { tagName: "INPUT", isContentEditable: false });
  handler(fakeEvent("Delete", typing));
  handler(fakeEvent("Backspace", Object.assign(new (globalThis as any).HTMLElement(), { tagName: "TEXTAREA" })));
  handler(fakeEvent("Delete", Object.assign(new (globalThis as any).HTMLElement(), { tagName: "DIV", isContentEditable: true })));
  assert.equal(calls.length, 3, "nothing fired while typing");
});

function fakeResults(items: unknown[], extra: { picked?: string[]; active?: boolean; moved?: string[] } = {}) {
  const moved = extra.moved ?? [];
  return {
    view: { items, key: "a.png", select: (key: string) => moved.push(key) },
    scroll: { itemRefs: { current: {} }, scrollRef: { current: null } },
    select: { active: extra.active ?? false, picked: new Set(extra.picked ?? []), total: items.length, allPicked: false, clear() {}, exit() {}, enter() {}, selectAll() {}, toggle() {} },
  };
}

test("Delete in the grid trashes the focused tile and moves the selection to its neighbour; typing keeps the key", async () => {
  const ui = await loadUi();
  const list = [item("a.png"), item("b.png"), item("c.png")];
  const trashed: unknown[] = [];
  let wake: () => void = () => undefined;
  ui.state.history = list;
  ui.state.trashHistoryItem = async (target: { filename: string }) => {
    trashed.push(target.filename);
    ui.state.history = ui.state.history.filter((h: { filename: string }) => h.filename !== target.filename);
    wake();
  };
  const moved: string[] = [];
  ui.renderDelete(fakeResults(list, { moved }));
  const onKey = ui.captured.current.onGridKeyDown as (event: unknown) => void;
  const tile = { tagName: "BUTTON", closest: (selector: string) => (selector === ".gallery__tile" ? {} : { getAttribute: () => "b.png" }) };
  const done = new Promise<void>((resolve) => { wake = resolve; });
  const event = fakeEvent("Delete", tile, { currentTarget: { tagName: "DIV" } });
  onKey(event);
  await done;
  await Promise.resolve();
  assert.deepEqual(trashed, ["b.png"], "the focused tile, not the selected one");
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(moved, ["c.png"], "the selection moves to the neighbour");
  const typing = { tagName: "INPUT", closest: () => ({}) };
  onKey(fakeEvent("Delete", typing, { currentTarget: { tagName: "DIV" } }));
  onKey(fakeEvent("Backspace", { tagName: "SPAN", closest: () => null }, { currentTarget: { tagName: "DIV" } }));
  assert.deepEqual(trashed, ["b.png"], "typing and keys on other controls do nothing");
});

test("a permanent delete asks in the app's dialog with Cancel as the default, and goes ahead only on yes", async () => {
  const ui = await loadUi();
  const detach = ui.host.attach();
  const list = [item("a.png"), item("b.png")];
  const deleted: string[] = [];
  ui.state.history = list;
  ui.state.permanentlyDeleteHistoryItemByShortcut = async (target: { filename: string }) => {
    assert.equal(ui.host.grant(target.filename), true, "the store is told the question was answered");
    deleted.push(target.filename);
  };
  ui.renderDelete(fakeResults(list));
  const { remove } = ui.captured.current;
  const refused = remove([list[0]], true);
  assert.equal(ui.host.current()?.kind, "permanentDelete");
  assert.equal(ui.host.current()?.subject, "a.png");
  ui.host.settle(false);
  await refused;
  assert.deepEqual(deleted, [], "Cancel deletes nothing");
  assert.equal(ui.host.grant("a.png"), false, "and leaves no grant behind");
  const accepted = remove([list[0]], true);
  ui.host.settle(true);
  await accepted;
  assert.deepEqual(deleted, ["a.png"]);
  detach();
  assert.equal(await ui.confirm("b.png"), false, "with nobody to ask, the answer is no");
  const markup = ui.manage();
  assert.match(markup, /<button[^>]*data-modal-initial-focus[^>]*data-variant="secondary"|<button[^>]*data-variant="secondary"[^>]*data-modal-initial-focus/, "Cancel has the focus");
  assert.match(markup, /<button[^>]*type="submit"[^>]*data-variant="destructive"|<button[^>]*data-variant="destructive"[^>]*type="submit"/, "the yes is drawn as destructive");
  assert.match(markup, /a\.png/);
});

test("a tile in select mode shows an empty or a checked box, and a plain tile shows neither", async () => {
  const ui = await loadUi();
  const toggle = () => undefined;
  const plain = ui.tile(undefined);
  assert.doesNotMatch(plain, /library-tile-mark|aria-pressed|gallery__tile-wrap--selecting/);
  const empty = ui.tile({ active: true, checked: false, selectable: true, onToggle: toggle });
  assert.match(empty, /gallery__tile-wrap--selecting/);
  assert.match(empty, /<button[^>]*class="gallery__tile[^"]*"[^>]*aria-pressed="false"/);
  assert.match(empty, /class="library-tile-mark"/);
  assert.doesNotMatch(empty, /gallery__tile-wrap--checked/);
  const checked = ui.tile({ active: true, checked: true, selectable: true, onToggle: toggle });
  assert.match(checked, /gallery__tile-wrap--checked/);
  assert.match(checked, /aria-pressed="true"/);
  assert.match(checked, /class="library-tile-mark is-checked" aria-hidden="true"><svg/, "the check glyph");
  assert.doesNotMatch(ui.tile({ active: true, checked: false, selectable: false, onToggle: toggle }), /library-tile-mark|aria-pressed/, "a tile that cannot be trashed has no box");
});

test("the select bar shows the count, and Select all, Move to Trash and Cancel with their enabled states", async () => {
  const ui = await loadUi();
  const list = [item("a.png"), item("b.png")];
  const none = ui.bar(fakeResults(list, { active: true }));
  assert.match(none, /role="toolbar"/);
  assert.match(none, /0장 선택됨/);
  assert.match(none, /<button[^>]*library-selectbar__trash[^>]*disabled/, "nothing picked: Move to Trash is off");
  assert.doesNotMatch(none, /<button[^>]*library-selectbar__all[^>]*disabled/);
  assert.match(none, /library-selectbar__cancel/);
  const some = ui.bar(fakeResults(list, { active: true, picked: ["a.png"] }));
  assert.match(some, /1장 선택됨/);
  assert.doesNotMatch(some, /<button[^>]*library-selectbar__trash[^>]*disabled/);
  const all = fakeResults(list, { active: true, picked: ["a.png", "b.png"] });
  all.select.allPicked = true;
  assert.match(ui.bar(all), /<button[^>]*library-selectbar__all[^>]*disabled/, "everything picked: Select all is off");
});

test("the results header carries the Select switch, and the bar appears only while the mode is on", async () => {
  const ui = await loadUi();
  const results = (active: boolean) => ({ ...fakeResults([item("a.png")], { active }),
    filters: { activeQuery: "", favoritesOnly: false, totalVisible: 1, totalAll: 1 }, scopeLimited: false });
  const off = ui.header(results(false));
  assert.match(off, /<button[^>]*library-select-toggle[^>]*aria-pressed="false"/);
  assert.doesNotMatch(off, /library-selectbar/);
  const on = ui.header(results(true));
  assert.match(on, /<button[^>]*library-select-toggle[^>]*aria-pressed="true"/);
  assert.match(on, /library-selectbar/);
  ui.state.libraryView = "viewer";
  assert.doesNotMatch(ui.header(results(true)), /library-select-toggle|library-selectbar/, "select mode is for the grid");
});

test("bulk trash from the select bar sends every picked result through the store with one call per image", async () => {
  const ui = await loadUi();
  const list = [item("a.png"), item("b.png"), item("c.png")];
  ui.state.history = list;
  const calls: string[] = [];
  ui.state.trashHistoryItem = async (target: { filename: string }) => { calls.push(target.filename); };
  const cleared: string[] = [];
  const results = fakeResults(list, { active: true, picked: ["a.png"] });
  results.select.clear = () => { cleared.push("clear"); };
  ui.renderDelete(results);
  await ui.captured.current.remove(ui.captured.current.pickedItems(), false);
  assert.deepEqual(calls, ["a.png"], "a single pick takes the one-image path");
  assert.deepEqual(ui.captured.current.pickedItems().map((i: { filename: string }) => i.filename), ["a.png"]);
});
