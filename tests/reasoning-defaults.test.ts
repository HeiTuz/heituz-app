import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import type * as Persistence from "../ui/src/store/storePersistence.ts";
import { REASONING_EFFORT_STORAGE_KEY } from "../ui/src/lib/reasoning.ts";
import { REASONING_LANE_DEFAULTS_MIGRATED_KEY } from "../ui/src/store/persistenceRegistry.ts";
import { resolveProviderOptions } from "../lib/providerOptions.ts";

test("new profiles run without reasoning while saved choices survive reload", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const rows = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => rows.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const bundle = await build({ stdin: {
    contents: 'import "./ui/src/store/useAppStore.ts"; export { loadReasoningEffort, saveReasoningEffort } from "./ui/src/store/storePersistence.ts";',
    resolveDir: process.cwd(),
  }, bundle: true, write: false, format: "iife", globalName: "reasoningPersistence", platform: "browser",
  define: { "import.meta.env": "{}" } });
  const output = bundle.outputFiles[0];
  assert.ok(output);
  const api: Pick<typeof Persistence, "loadReasoningEffort" | "saveReasoningEffort"> =
    new Function(output.text + "\nreturn reasoningPersistence;\n//# sourceURL=reasoning-persistence-test.js")();
  rows.clear();

  const effort = api.loadReasoningEffort();
  assert.equal(effort, "none");
  const request = resolveProviderOptions(null, { provider: "oauth", rawModel: "gpt-6.1-terra", rawReasoningEffort: effort });
  assert.equal(request.error, undefined);
  assert.equal(request.reasoningEffort, "none");
  assert.equal(rows.size, 0, "reading defaults must not overwrite saved settings");

  api.saveReasoningEffort("medium");
  assert.equal(api.loadReasoningEffort(), "medium");
  api.saveReasoningEffort("high");
  assert.equal(api.loadReasoningEffort(), "high");
  rows.set(REASONING_EFFORT_STORAGE_KEY, "unsupported-future-value");
  assert.equal(api.loadReasoningEffort(), "none");
  assert.equal(api.loadReasoningEffort("api"), "medium", "an unsaved effort on the API-key lane keeps medium");
  assert.equal(rows.get(REASONING_EFFORT_STORAGE_KEY), "unsupported-future-value");
});

type LaneState = { provider: string; reasoningEffort: string; reasoningEffortChosen: boolean; setReasoningEffort(e: string): void;
  getResolvedSize(): string };
type LaneApp = {
  useAppStore: { getState(): LaneState; setState(partial: { provider: string }): void };
  captureImageOptions(s: LaneState): { reasoningEffort?: string };
  imageRequestOptions(provider: string, model: string | undefined, values: { reasoningEffort?: string }): { reasoningEffort?: string };
  runSettingsOf(state: LaneState, prefs: { engine: string; models: Record<string, string> }, size: string): { reasoningEffort?: string };
  formBindingsOf(source: unknown): { reasoningEffort?: string };
  formSourceOf(state: LaneState): unknown;
  applyFormBindings(bindings: Record<string, unknown>, only?: ReadonlySet<string>): string[];
  withLaneEffort(source: { kind: string; bindings: Record<string, unknown> }): { bindings: Record<string, unknown> };
};

/** A fresh app over what localStorage holds now, as the app builds it at start. */
async function freshApp(): Promise<LaneApp> {
  const bundle = await build({ stdin: {
    contents: [
      'export { useAppStore } from "./ui/src/store/useAppStore.ts";',
      'export { captureImageOptions, imageRequestOptions } from "./ui/src/lib/imageOptionSupport.ts";',
      'export { runSettingsOf } from "./ui/src/store/storeRunContext.ts";',
      'export { formBindingsOf } from "./ui/src/lib/basicImageForm.ts";',
      'export { formSourceOf } from "./ui/src/store/storeFormRun.ts";',
      'export { applyFormBindings } from "./ui/src/store/applyFormBindings.ts";',
      'export { withLaneEffort } from "./ui/src/store/settingsRestore.ts";',
    ].join("\n"),
    resolveDir: process.cwd(),
  }, bundle: true, write: false, format: "iife", globalName: "reasoningLaneApp", platform: "browser",
  define: { "import.meta.env": "{}" } });
  const output = bundle.outputFiles[0];
  assert.ok(output);
  return new Function(output.text + "\nreturn reasoningLaneApp;\n//# sourceURL=reasoning-lane-app-test.js")() as LaneApp;
}

function memoryStorage(t: { after(fn: () => void): void }): Map<string, string> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const rows = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => rows.set(key, value),
    removeItem: (key: string) => rows.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  return rows;
}

test("an unpicked effort is left out of every request so each step gets its own lane's default", async (t) => {
  const rows = memoryStorage(t);
  const app = await freshApp();
  const store = app.useAppStore;
  assert.equal(store.getState().reasoningEffortChosen, false);

  // The selector shows the panel lane's default ...
  store.setState({ provider: "oauth" });
  assert.equal(store.getState().reasoningEffort, "none");
  store.setState({ provider: "api" });
  assert.equal(store.getState().reasoningEffort, "medium");
  store.setState({ provider: "oauth" });
  assert.equal(store.getState().reasoningEffort, "none");
  assert.equal(rows.has(REASONING_EFFORT_STORAGE_KEY), false, "following the lane saves nothing");

  // ... but no request, node option, form binding or run setting carries it, so nothing freezes the panel's lane default.
  const state = store.getState();
  assert.equal(app.captureImageOptions(state).reasoningEffort, undefined, "a node that keeps the panel's options keeps no effort");
  assert.equal("reasoningEffort" in app.imageRequestOptions("api", "gpt-5.6-luna", app.captureImageOptions(state)), false);
  assert.equal("reasoningEffort" in app.imageRequestOptions("oauth", "gpt-6.1-terra", app.captureImageOptions(state)), false);
  assert.equal(app.runSettingsOf(state, { engine: "claude", models: {} }, "1024x1024").reasoningEffort, undefined);
  assert.equal(app.formBindingsOf(app.formSourceOf(state)).reasoningEffort, undefined, "opening a form or reattaching does not pick an effort");

  // The server fills the default of the lane the step runs on.
  assert.equal(resolveProviderOptions(null, { provider: "oauth", rawModel: "gpt-6.1-terra", rawReasoningEffort: undefined }).reasoningEffort, "none");
  assert.equal(resolveProviderOptions(null, { provider: "api", rawModel: "gpt-5.6-luna", rawReasoningEffort: undefined }).reasoningEffort, "medium");
});

test("a picked effort goes with every request on every lane and survives a restart", async (t) => {
  const rows = memoryStorage(t);
  const store = (await freshApp()).useAppStore;
  store.getState().setReasoningEffort("high");
  assert.equal(rows.get(REASONING_EFFORT_STORAGE_KEY), "high");
  store.setState({ provider: "api" });
  assert.equal(store.getState().reasoningEffort, "high");
  store.setState({ provider: "oauth" });
  assert.equal(store.getState().reasoningEffort, "high");

  rows.set(REASONING_EFFORT_STORAGE_KEY, "none");
  const app = await freshApp();
  const restarted = app.useAppStore;
  assert.equal(restarted.getState().reasoningEffortChosen, true);
  restarted.setState({ provider: "api" });
  assert.equal(restarted.getState().reasoningEffort, "none");
  assert.equal(app.imageRequestOptions("api", "gpt-5.6-luna", app.captureImageOptions(restarted.getState())).reasoningEffort, "none");
});

test("a medium saved under the old shared default is dropped; a medium picked now and other saved picks stay", async (t) => {
  const rows = memoryStorage(t);
  rows.set(REASONING_EFFORT_STORAGE_KEY, "medium");
  const migrated = (await freshApp()).useAppStore;
  assert.equal(rows.has(REASONING_EFFORT_STORAGE_KEY), false);
  assert.equal(rows.has(REASONING_LANE_DEFAULTS_MIGRATED_KEY), false, "launching writes no marker");
  assert.equal(migrated.getState().reasoningEffortChosen, false);

  // A medium the user picks now carries the pick marker and survives the next launch.
  migrated.getState().setReasoningEffort("medium");
  const later = (await freshApp()).useAppStore;
  assert.equal(later.getState().reasoningEffortChosen, true);
  assert.equal(later.getState().reasoningEffort, "medium");

  const other = memoryStorage(t);
  other.set(REASONING_EFFORT_STORAGE_KEY, "high");
  const kept = (await freshApp()).useAppStore;
  assert.equal(kept.getState().reasoningEffortChosen, true);
  assert.equal(kept.getState().reasoningEffort, "high");
});

test("a restored or reattached request picks only an effort that differs from its lane default", async (t) => {
  const rows = memoryStorage(t);
  const app = await freshApp();
  const store = app.useAppStore;
  const only = new Set(["provider", "model", "reasoningEffort"]);

  // A result made unpicked on the subscription lane recorded the lane default: restoring it picks nothing.
  app.applyFormBindings({ provider: "oauth", model: "gpt-6.1-terra", reasoningEffort: "none" }, only);
  assert.equal(store.getState().reasoningEffortChosen, false);
  assert.equal(rows.has(REASONING_EFFORT_STORAGE_KEY), false);
  store.setState({ provider: "api" });
  assert.equal(store.getState().reasoningEffort, "medium", "the API-key lane still gets its own default afterwards");

  // A recorded effort other than the lane default is the pick that request was made with.
  app.applyFormBindings({ provider: "oauth", model: "gpt-6.1-terra", reasoningEffort: "high" }, only);
  assert.equal(store.getState().reasoningEffortChosen, true);
  assert.equal(store.getState().reasoningEffort, "high");

  // A form made unpicked carries no effort; applying it clears the pick so the same request comes back.
  app.applyFormBindings({ provider: "oauth", model: "gpt-6.1-terra" }, only);
  assert.equal(store.getState().reasoningEffortChosen, false);
  assert.equal(store.getState().reasoningEffort, "none");
  assert.equal(rows.has(REASONING_EFFORT_STORAGE_KEY), false);
  assert.equal(app.formBindingsOf(app.formSourceOf(store.getState())).reasoningEffort, undefined);

  // A lane that takes no effort leaves the pick alone.
  store.getState().setReasoningEffort("high");
  app.applyFormBindings({ provider: "grok", model: "grok-imagine-image-2.0" }, only);
  assert.equal(store.getState().reasoningEffortChosen, true);
  assert.equal(store.getState().reasoningEffort, "high");
});

test("restoring a result made unpicked restores the lane default it ran with, not a pick left in the panel", async (t) => {
  memoryStorage(t);
  const app = await freshApp();
  const restored = (bindings: Record<string, unknown>) => app.withLaneEffort({ kind: "run", bindings }).bindings.reasoningEffort;
  assert.equal(restored({ provider: "oauth", model: "gpt-6.1-terra" }), "none");
  assert.equal(restored({ provider: "api", model: "gpt-5.6-luna" }), "medium");
  assert.equal(restored({ provider: "oauth", model: "gpt-6.1-terra", reasoningEffort: "high" }), "high");
  assert.equal(restored({ provider: "grok", model: "grok-imagine-image-2.0" }), undefined);

  const store = app.useAppStore;
  store.getState().setReasoningEffort("high");
  app.applyFormBindings(app.withLaneEffort({ kind: "run", bindings: { provider: "oauth", model: "gpt-6.1-terra" } }).bindings,
    new Set(["provider", "model", "reasoningEffort"]));
  assert.equal(store.getState().reasoningEffortChosen, false);
  assert.equal(store.getState().reasoningEffort, "none");
});
