import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/** SH-01: the Grok size the user picked (ratio, resolution) survives a reload and a setting saved after it. */
interface Fixture {
  pick(ratio: string, resolution: "1k" | "1.5k" | "2k"): void;
  saveAnotherSetting(): void;
  stored(): Record<string, unknown>;
  storeRaw(value: unknown): void;
  loaded(): { grokAspectRatio?: string; grokResolution?: string };
}

function loadFixture(): Promise<{ fixture(): Fixture }> {
  return loadUiModule<{ fixture(): Fixture }>(`
      import { setGrokAspectRatioImpl, setGrokResolutionImpl } from "./ui/src/store/storeSettingsImpl";
      import { loadGenerationDefaults, saveGenerationDefaultsPatch } from "./ui/src/store/storePersistence";
      import { GENERATION_DEFAULTS_STORAGE_KEY } from "./ui/src/store/persistenceRegistry";
      export function fixture() {
        const storage = new Map();
        Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key),
        } });
        let state = {};
        const set = (patch) => { state = { ...state, ...patch }; };
        const loaded = () => {
          const defaults = loadGenerationDefaults();
          return { grokAspectRatio: defaults.grokAspectRatio, grokResolution: defaults.grokResolution };
        };
        return {
          pick: (ratio, resolution) => { setGrokAspectRatioImpl(ratio, set); setGrokResolutionImpl(resolution, set); },
          saveAnotherSetting: () => saveGenerationDefaultsPatch({ format: "webp" }),
          stored: () => JSON.parse(storage.get(GENERATION_DEFAULTS_STORAGE_KEY) ?? "{}"),
          storeRaw: (value) => storage.set(GENERATION_DEFAULTS_STORAGE_KEY, JSON.stringify(value)),
          loaded,
        };
      }
  `);
}

test("SH-01 the Grok ratio and resolution survive a reload and the settings saved after them", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    const mod = await loadFixture();
    const f = mod.fixture();
    f.pick("16:9", "2k");
    assert.deepEqual(f.stored(), { grokAspectRatio: "16:9", grokResolution: "2k" }, "both parts of the Grok size are saved");
    assert.equal(f.loaded().grokAspectRatio, "16:9", "a reload gives the ratio back");
    assert.equal(f.loaded().grokResolution, "2k", "a reload gives the resolution back");
    f.saveAnotherSetting();
    assert.equal(f.loaded().grokAspectRatio, "16:9", "a setting saved later keeps the ratio");
    assert.equal(f.loaded().grokResolution, "2k", "a setting saved later keeps the resolution");
    f.storeRaw({ grokAspectRatio: "16:9", grokResolution: "8k" });
    assert.equal(f.loaded().grokResolution, undefined, "a tier the Grok lane does not have is not restored");
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
