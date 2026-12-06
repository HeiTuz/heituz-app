import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";

// Run: node --import tsx --test tests/node-in-place-settings-match-dialog.test.ts
// A node's in-place run asks first in the app's dialog; what the dialog shows must be what the run request carries.
// The real consumer (the dialog's model builder and the in-place run) is bundled; only browser globals and the transport are fake.
const repoRoot = fileURLToPath(new URL("../", import.meta.url));

class FakeStorage {
  values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(String(key)) ?? null; }
  setItem(key: string, value: string) { this.values.set(String(key), String(value)); }
  removeItem(key: string) { this.values.delete(String(key)); }
  clear() { this.values.clear(); }
}
class FakeEventSource {
  static OPEN = 1;
  static CLOSED = 2;
  readyState = 1;
  addEventListener() {}
  close() { this.readyState = 2; }
}

interface Consumer {
  executeDialogModel(nodes: unknown[], state: unknown): { rows: Array<{ provider: string; model: string }> };
  mapSessionToGraph(session: unknown): Record<string, unknown>;
  runGenerateNodeInPlaceImpl(id: string, options: object, set: (patch: object) => void, get: () => unknown, save: (list: unknown[]) => void): Promise<string | null>;
  runSettingsOf(state: unknown, prefs: unknown, size: string, target?: unknown): { model: string };
}

async function loadConsumer(): Promise<Consumer> {
  const result = await build({
    stdin: { resolveDir: repoRoot, contents: `
      export { executeDialogModel } from "./ui/src/lib/nodeExecutionConsent.ts";
      export { mapSessionToGraph } from "./ui/src/store/storeGraphSave.ts";
      export { runGenerateNodeInPlaceImpl } from "./ui/src/store/storeNodeGenImpl.ts";
      export { runSettingsOf } from "./ui/src/store/storeRunContext.ts";
    ` },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external", define: { "import.meta.env": "{}" },
  });
  const bridge: { exports: Record<string, unknown> } = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0]!.text)(
    createRequire(join(repoRoot, "ui", "in-place-settings-bridge.cjs")), bridge, bridge.exports);
  return bridge.exports as unknown as Consumer;
}

function installGlobals(posts: Array<{ url: string; body: string }>) {
  const replacements: Record<string, unknown> = {
    localStorage: new FakeStorage(), sessionStorage: new FakeStorage(), EventSource: FakeEventSource,
    fetch: async (url: unknown, options?: { method?: string; body?: string }) => {
      if (options?.method === "POST") posts.push({ url: String(url), body: String(options.body) });
      throw new Error("in-place settings test: network forbidden");
    },
  };
  const saved = new Map(Object.keys(replacements).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

for (const [label, nodeModel] of [["a node with its own model", "gpt-6.1-sol"], ["a node without a model", ""]] as const) {
  test(`in-place run: the model the dialog shows is the model the request carries (${label})`, async () => {
    const posts: Array<{ url: string; body: string }> = [];
    const restore = installGlobals(posts);
    try {
      const consumer = await loadConsumer();
      const session = { id: "s1", title: "t", createdAt: 1, updatedAt: 1, graphVersion: 1, edges: [],
        nodes: [{ id: "n1", x: 0, y: 0, data: { prompt: "a harbour at dawn", provider: "oauth", model: nodeModel, size: "1024x1024", status: "ready" } }] };
      const state: Record<string, unknown> = {
        ...consumer.mapSessionToGraph(session),
        provider: "oauth", imageModel: "gpt-6.1-terra", referenceLimit: 5, videoModelSelected: false,
        activeSessionId: "s1", activeSessionGraphVersion: 1, inFlight: [], activeGenerations: 0,
        quality: "auto", format: "png", moderation: "auto", reasoningEffort: "medium", webSearchEnabled: false, storyboardActive: false,
        negativePrompt: "", naiOptionOverrides: {}, getResolvedSize: () => "1024x1024",
        startInFlightPolling() {}, showToast() {}, showErrorCard() {}, scheduleGraphSave() {}, flushGraphSave: async () => {},
      };
      const shown = consumer.executeDialogModel(state.graphNodes as unknown[], state).rows[0]!.model;
      assert.equal(shown, nodeModel || "gpt-6.1-terra", "the dialog prefers the node's model, else the panel's");
      await consumer.runGenerateNodeInPlaceImpl("n1", {}, (patch) => Object.assign(state, patch), () => state, () => {});
      const runs = posts.filter((post) => post.url === "/api/runs");
      assert.equal(runs.length, 1);
      assert.equal(JSON.parse(runs[0]!.body).settings.model, shown);
    } finally { restore(); }
  });
}
