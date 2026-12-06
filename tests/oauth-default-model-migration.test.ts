import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import type * as Persistence from "../ui/src/store/coreSelectionPersistence.ts";
import {
  CORE_SELECTION_MEMORY_STORAGE_KEY, IMAGE_MODEL_STORAGE_KEY, OAUTH_DEFAULT_MODEL_MIGRATED_KEY,
} from "../ui/src/store/persistenceRegistry.ts";

const generationKey = "imggen2.generationDefaults";
const memory = (lanes: unknown) => JSON.stringify({ version: 1, lanes });

class MemoryStorage {
  rows = new Map<string, string>();
  throws = false;
  getItem(k: string) { if (this.throws) throw Error("blocked"); return this.rows.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.throws) throw Error("blocked"); this.rows.set(k, v); }
}

let loaded: typeof Persistence | undefined;
async function withStorage(run: (api: typeof Persistence, storage: MemoryStorage) => void) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    if (!loaded) {
      const result = await build({ stdin: {
        contents: 'import "./ui/src/store/useAppStore.ts"; export * from "./ui/src/store/coreSelectionPersistence.ts";', resolveDir: process.cwd(),
      }, bundle: true, write: false, format: "iife", globalName: "oauthMigration", platform: "browser",
      define: { "import.meta.env": "{}" } });
      loaded = new Function(result.outputFiles[0]!.text + "\nreturn oauthMigration;\n//# sourceURL=oauth-migration-bundle.js")();
    }
    storage.rows.clear(); // booting the store ran the migration once; start each case from the state it sets up
    run(loaded!, storage);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("a saved Terra on the subscription lane moves to the default once and leaves the marker", async () => {
  await withStorage((api, s) => {
    s.rows.set(IMAGE_MODEL_STORAGE_KEY, "gpt-6.1-terra");
    s.rows.set(generationKey, JSON.stringify({ provider: "oauth" }));
    s.rows.set(CORE_SELECTION_MEMORY_STORAGE_KEY, memory({ oauth: { kind: "image", image: "gpt-6.1-terra" } }));
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.get(IMAGE_MODEL_STORAGE_KEY), "gpt-6.2-sol");
    assert.equal(api.loadCoreSelectionMemory().oauth?.image, "gpt-6.2-sol");
    assert.equal(s.rows.get(OAUTH_DEFAULT_MODEL_MIGRATED_KEY), "1");
  });
});

test("a Terra picked after the migration stays", async () => {
  await withStorage((api, s) => {
    s.rows.set(OAUTH_DEFAULT_MODEL_MIGRATED_KEY, "1");
    s.rows.set(IMAGE_MODEL_STORAGE_KEY, "gpt-6.1-terra");
    s.rows.set(CORE_SELECTION_MEMORY_STORAGE_KEY, memory({ oauth: { kind: "image", image: "gpt-6.1-terra" } }));
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.get(IMAGE_MODEL_STORAGE_KEY), "gpt-6.1-terra");
    assert.equal(api.loadCoreSelectionMemory().oauth?.image, "gpt-6.1-terra");
  });
});

test("a model saved before the migration ever ran counts as a pick and stays", async () => {
  await withStorage((api, s) => {
    api.persistCoreSelection({ provider: "oauth", imageModel: "gpt-6.1-terra", videoModelSelected: false, comfyWorkflow: null, comfyVideoWorkflow: null });
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.get(IMAGE_MODEL_STORAGE_KEY), "gpt-6.1-terra");
  });
});

test("other models and other lanes are left alone", async () => {
  await withStorage((api, s) => {
    s.rows.set(IMAGE_MODEL_STORAGE_KEY, "gpt-6.1-sol");
    s.rows.set(CORE_SELECTION_MEMORY_STORAGE_KEY, memory({
      oauth: { kind: "image", image: "gpt-6-sol" }, api: { kind: "image", image: "gpt-5.6-sol" },
    }));
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.get(IMAGE_MODEL_STORAGE_KEY), "gpt-6.1-sol");
    assert.equal(api.loadCoreSelectionMemory().oauth?.image, "gpt-6-sol");
    assert.equal(api.loadCoreSelectionMemory().api?.image, "gpt-5.6-sol");
  });
  await withStorage((api, s) => {
    // The panel's saved model belongs to the current lane: with the API lane current it is not the subscription pick.
    s.rows.set(IMAGE_MODEL_STORAGE_KEY, "gpt-6.1-terra");
    s.rows.set(generationKey, JSON.stringify({ provider: "api" }));
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.get(IMAGE_MODEL_STORAGE_KEY), "gpt-6.1-terra");
  });
});

test("missing, malformed or unreadable storage does not throw", async () => {
  await withStorage((api, s) => {
    api.migrateSavedOauthDefaultModel();
    assert.equal(s.rows.size, 0, "a bare launch writes nothing");
  });
  await withStorage((api, s) => {
    s.rows.set(generationKey, "{broken");
    s.rows.set(CORE_SELECTION_MEMORY_STORAGE_KEY, "{broken");
    assert.doesNotThrow(() => api.migrateSavedOauthDefaultModel());
  });
  await withStorage((api, s) => {
    s.throws = true;
    assert.doesNotThrow(() => api.migrateSavedOauthDefaultModel());
  });
});
