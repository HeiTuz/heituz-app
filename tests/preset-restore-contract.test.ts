import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { build } from "esbuild";
import { buildImggen2Xmp, buildImggen2MetadataPayload, parseImggen2Xmp } from "../lib/imageMetadata.ts";

/**
 * The Home preset grid was removed in 3.3.0. That leaves a trap: a presetIds
 * array stored by an earlier version would keep prepending its prompt fragment
 * to every generation, with no UI left to show or clear it.
 *
 * storePersistence.ts reaches Vite-only `import.meta.env` through the provider
 * registry, so the real loader is bundled with esbuild (env stubbed, as
 * core-selection-transport.test.ts does) and run against stored payloads with a
 * localStorage stand-in. If someone re-adds the presetIds branch, the loader
 * starts returning it and these tests fail.
 */

const persistenceSource = readFileSync("ui/src/store/storePersistence.ts", "utf8");

const bundled = await build({
  stdin: { resolveDir: process.cwd(), contents: 'export { loadGenerationDefaults, saveGenerationDefaultsPatch } from "./ui/src/store/storePersistence.ts";' },
  bundle: true, write: false, platform: "browser", format: "iife", globalName: "persistence",
  define: { "import.meta.env": "{}" }, logLevel: "silent",
});
const persistence = new Function("localStorage", `${bundled.outputFiles[0]!.text}\nreturn persistence;`);

/** Runs the real loader against a stored payload. */
function restoreDefaults(payload: unknown): Record<string, unknown> {
  const storage = { getItem: () => (payload === undefined ? null : JSON.stringify(payload)), setItem() {} };
  return persistence(storage).loadGenerationDefaults() as Record<string, unknown>;
}

describe("preset restore contract", () => {
  it("drops a stored presetIds array instead of restoring it", () => {
    const restored = restoreDefaults({
      provider: "oauth",
      presetIds: ["cinematic", "golden-hour"],
    });

    assert.equal(
      restored.presetIds,
      undefined,
      "a stored preset selection must not come back: nothing can clear it anymore",
    );
  });

  it("keeps every other stored default while dropping presetIds", () => {
    const restored = restoreDefaults({
      provider: "grok",
      quality: "high",
      format: "png",
      prompt: "a lighthouse at dusk",
      count: 3,
      presetIds: ["anime"],
    });

    assert.equal(restored.provider, "grok");
    assert.equal(restored.quality, "high");
    assert.equal(restored.format, "png");
    assert.equal(restored.prompt, "a lighthouse at dusk");
    assert.equal(restored.count, 3);
    assert.equal(restored.presetIds, undefined);
  });

  it("survives a stored payload with no presetIds at all", () => {
    const restored = restoreDefaults({ provider: "api", count: 2 });

    assert.equal(restored.provider, "api");
    assert.equal(restored.count, 2);
    assert.equal(restored.presetIds, undefined);
  });

  it("no longer resolves preset definitions while loading defaults", () => {
    // getPresetById was imported only to validate stored ids. Keeping the
    // import would mean the catalog is still on the restore path.
    assert.ok(
      !persistenceSource.includes("getPresetById"),
      "storePersistence must not reach into the preset catalog anymore",
    );
  });

  it("rebuilds saved defaults from the loader, so a stale array cannot survive a write", () => {
    // saveGenerationDefaultsPatch spreads loadGenerationDefaults() before the
    // patch. Since the loader now drops presetIds, every write drops it too.
    assert.match(
      persistenceSource,
      /export function saveGenerationDefaultsPatch[\s\S]*?const current = loadGenerationDefaults\(\)[\s\S]*?\.\.\.current/,
    );
  });

  it("round-trips preset IDs through XMP generation metadata", () => {
    // Unchanged on purpose: historical images carry presetIds as provenance and
    // that parser stays readable even though the UI can no longer set them.
    const metadata = buildImggen2MetadataPayload({
      prompt: "A cinematic city",
      presetIds: ["cinematic", "golden-hour"],
    });

    const restored = parseImggen2Xmp(buildImggen2Xmp(metadata));
    assert.deepEqual(restored?.presetIds, ["cinematic", "golden-hour"]);
  });
});
