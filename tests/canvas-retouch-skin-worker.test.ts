import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";
import { reactStub } from "./panelHooksStub.ts";

// The worker client is a fake the test drives: it counts creations and hands out the build promises to settle by hand.
const fakeWorker: Plugin = { name: "fake-skin-worker", setup(build) {
  build.onResolve({ filter: /\/skinBaseWorker$/ }, () => ({ path: "worker", namespace: "skin-fake" }));
  build.onResolve({ filter: /\/skinPack$/ }, (args) => (args.importer.endsWith("useSkinPack.ts") ? { path: "pack", namespace: "skin-fake" } : undefined));
  build.onResolve({ filter: /\/skinTexturePack$/ }, () => ({ path: "texture", namespace: "skin-fake" }));
  build.onLoad({ filter: /.*/, namespace: "skin-fake" }, ({ path }) => ({
    loader: "js",
    contents: path === "pack" ? "export const composeSkinPack = (base, skin) => ({ composedFrom: base, skin });"
      : path === "texture" ? "export const buildSkinTexturePack = () => null;"
        : `
    export class SkinBaseError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
    export const log = { created: 0, disposed: 0, requests: [] };
    export function getSkinBaseClient() {
      log.created += 1;
      return { build(request) { return new Promise((resolve, reject) => log.requests.push({ request, resolve, reject })); } };
    }
    export function disposeSkinBaseClient() { log.disposed += 1; }`,
  }));
} };

const FIXTURE = `
  import { begin, reset, commit, unmount } from "hooks-stub-control";
  import { log, SkinBaseError } from "./ui/src/lib/retouch/skinBaseWorker";
  import { DEFAULT_RECIPE } from "./ui/src/lib/retouch/recipe";
  import { useSkinPack } from "./ui/src/components/canvas-mode/retouch/useSkinPack";
  const raw = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
  const NEUTRAL = DEFAULT_RECIPE.skin;
  const rawRef = { current: raw };
  const failures = [];
  const onFailed = (failed) => failures.push(failed);
  let props;
  const render = () => { begin(); const out = useSkinPack(props.open, props.skinTab, props.skin, null, rawRef, props.version, onFailed); commit(); return out.pack; };
  const renderState = () => { begin(); const out = useSkinPack(props.open, props.skinTab, props.skin, null, rawRef, props.version, onFailed); commit(); return out; };
  const start = (next) => { reset(); log.created = 0; log.disposed = 0; log.requests.length = 0; failures.length = 0; props = { open: true, skinTab: false, skin: NEUTRAL, version: 1, ...next }; };
  const state = () => ({ created: log.created, requests: log.requests.length, disposed: log.disposed, failedNotices: failures.filter(Boolean).length });
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  export async function lazyCreation() {
    start({});
    render();                       // nothing wanted yet: panel open, skin tab not shown, no skin value
    const idle = state();
    props = { ...props, skinTab: true };
    render();
    return { idle, wanted: state() };
  }
  export async function cancelledShowsNothing() {
    start({ skinTab: true });
    render();
    props = { ...props, skin: { ...NEUTRAL, selected: 1 } };   // a newer request replaces the first
    render();
    log.requests[0].reject(new SkinBaseError("cancelled", "replaced"));
    await flush();
    const afterCancel = state();
    log.requests[1].resolve({ raw, base: "second" });
    await flush();
    const pack = render();
    return { afterCancel, final: state(), packBase: pack && pack.composedFrom.base };
  }
  export async function cancelledAlone() {
    start({ skinTab: true });
    render();
    log.requests[0].reject(new SkinBaseError("cancelled", "replaced elsewhere"));
    await flush();
    return { ...state(), pack: render() };
  }
  export async function failedIsReportedOnce() {
    start({ skinTab: true });
    render();
    log.requests[0].reject(new SkinBaseError("failed", "boom"));
    await flush();
    return { ...state(), pack: render() };
  }
  export async function disposedIsIgnored() {
    start({ skinTab: true });
    render();
    log.requests[0].reject(new SkinBaseError("disposed", "stopped"));
    await flush();
    return state();
  }
  export async function leavingTheTabStopsTheWorker() {
    start({ skinTab: true });
    render();
    props = { ...props, skinTab: false };   // no skin value either: no longer wanted
    render();
    const left = state();
    props = { ...props, skinTab: true };
    render();
    return { left, back: state() };
  }
  export async function valuesKeepTheWorkerAlive() {
    start({ skinTab: false, skin: { ...NEUTRAL, smooth: 40 } });
    render();
    props = { ...props, skinTab: true };
    render();
    props = { ...props, skinTab: false };      // the tab is left, but a skin value is set: still wanted
    render();
    return state();
  }
  export async function pendingUntilTheBaseArrives() {
    start({ skinTab: true });
    const waiting = renderState();                      // the analysis was asked for and has not answered
    log.requests[0].resolve({ raw, base: "first" });
    await flush();
    const arrived = renderState();
    props = { ...props, skin: { ...NEUTRAL, selected: 1 } };   // another face: the old analysis is not this one
    const another = renderState();
    return { waiting: waiting.pending, waitingPack: waiting.pack, arrived: arrived.pending, arrivedPack: arrived.pack && arrived.pack.composedFrom.base, another: another.pending, anotherPack: another.pack };
  }
  export async function failedIsNotPending() {
    start({ skinTab: true });
    renderState();
    log.requests[0].reject(new SkinBaseError("failed", "boom"));
    await flush();
    const out = renderState();
    return { pending: out.pending, pack: out.pack };
  }
  export async function notWantedIsNotPending() {
    start({ skinTab: false });
    return renderState().pending;
  }
  export async function unmountStopsTheWorker() {
    start({ skinTab: true });
    render();
    unmount();
    return state();
  }`;

type Counts = { created: number; requests: number; disposed: number; failedNotices: number };
const load = () => loadUiModule<Record<string, () => Promise<unknown>>>(FIXTURE, [reactStub(["useSkinPack.ts"]), fakeWorker]);

test("no skin worker is created until the skin is first wanted", async () => {
  const m = await load();
  const result = await m.lazyCreation() as { idle: Counts; wanted: Counts };
  assert.deepEqual(result.idle, { created: 0, requests: 0, disposed: 0, failedNotices: 0 });
  assert.equal(result.wanted.created, 1);
  assert.equal(result.wanted.requests, 1);
});

test("a build replaced by a newer one shows nothing and changes nothing; the newer one lands", async () => {
  const m = await load();
  const result = await m.cancelledShowsNothing() as { afterCancel: Counts; final: Counts; packBase: string };
  assert.equal(result.afterCancel.failedNotices, 0, "no failure notice for a cancelled build");
  assert.equal(result.final.failedNotices, 0);
  assert.equal(result.packBase, "second");
});

test("a cancelled build that nothing re-requested leaves no notice and no pack", async () => {
  const m = await load();
  assert.deepEqual(await m.cancelledAlone(), { created: 1, requests: 1, disposed: 0, failedNotices: 0, pack: null });
});

test("only a failed build is reported, and a disposed one is ignored", async () => {
  const m = await load();
  const failed = await m.failedIsReportedOnce() as Counts & { pack: unknown };
  assert.equal(failed.failedNotices, 1);
  assert.equal(failed.pack, null);
  assert.deepEqual(await m.disposedIsIgnored(), { created: 1, requests: 1, disposed: 0, failedNotices: 0 });
});

test("the worker stops when the skin is no longer wanted, not while a skin value is set, and when the panel unmounts", async () => {
  const m = await load();
  const left = await m.leavingTheTabStopsTheWorker() as { left: Counts; back: Counts };
  assert.equal(left.left.disposed, 1);
  assert.equal(left.back.created, 2, "wanting the skin again starts a fresh worker");
  assert.equal((await m.valuesKeepTheWorkerAlive() as Counts).disposed, 0);
  assert.equal((await m.unmountStopsTheWorker() as Counts).disposed, 1);
});

test("the skin is pending from the request until its analysis arrives, for the next face too; a failure and an unwanted skin are not pending", async () => {
  const m = await load();
  assert.deepEqual(await m.pendingUntilTheBaseArrives(), {
    waiting: true, waitingPack: null, arrived: false, arrivedPack: "first", another: true, anotherPack: null,
  });
  assert.deepEqual(await m.failedIsNotPending(), { pending: false, pack: null });
  assert.equal(await m.notWantedIsNotPending(), false);
});

test("the skin analysis follows what the person set, not the view: holding the original does not restart it, and apply waits for it", () => {
  const retouch = readFileSync(new URL("../ui/src/components/canvas-mode/retouch/useCanvasRetouch.ts", import.meta.url), "utf8");
  const gpu = readFileSync(new URL("../ui/src/components/canvas-mode/retouch/useRetouchGpu.ts", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../ui/src/components/canvas-mode/retouch/CanvasRetouchPanel.tsx", import.meta.url), "utf8");
  assert.match(retouch, /recipe: compare\.showOriginal \? DEFAULT_RECIPE : recipe,/, "the view swaps the recipe for the neutral one");
  assert.match(retouch, /skinRecipe: recipe\.skin/, "the analysis keeps the real skin");
  assert.match(gpu, /useSkinPack\(open, skinTab, skinRecipe,/);
  assert.doesNotMatch(gpu, /useSkinPack\(open, skinTab, recipe\.skin/);
  assert.match(retouch, /skinActive\(recipe\.skin\) \? \(gpu\.skinFailed \? "failed" : gpu\.skinPending \? "loading" : null\) : null/);
  assert.match(retouch, /skinBlock === "failed"[\s\S]{0,120}return undefined;[\s\S]{0,60}skinBlock === "loading"\) return undefined/, "a picture without its skin work is not saved");
  assert.match(panel, /retouch\.showOriginal \|\| retouch\.skinWaiting/);
});
