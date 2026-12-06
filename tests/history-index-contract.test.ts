import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

test("history index invalidates after every generated asset writer finalizes metadata", () => {
  // Classic, multimode, edit and node results are committed by the engine (lib/engine/resultCommit.ts): the index is
  // invalidated right after the ledger marks the attempt succeeded, on the live path and on the recovery path.
  const commit = readSource("lib/engine/resultCommit.ts");
  assert.match(commit, /finishSucceeded\([^;]*\);\s*invalidateHistoryIndex\(\);/);
  assert.equal((commit.match(/finishSucceeded\([^;]*\);\s*invalidateHistoryIndex\(\);/g) ?? []).length, 2);
  // The writers that still write result files themselves invalidate after the write.
  const writers = [
    "lib/nodeStore.ts",
    "lib/localImportStore.ts",
  ];
  for (const path of writers) {
    const source = readSource(path);
    assert.match(source, /invalidateHistoryIndex/);
    assert.match(source, /(?:writeFile|writeNewNodeFiles)\([\s\S]+?invalidateHistoryIndex\(\)/);
  }
  // Canvas publishes both prepared files through its rollback boundary before invalidating history.
  assert.match(readSource("lib/canvasVersionStore.ts"), /await commitCanvasVersion\([\s\S]+?\);\s*invalidateHistoryIndex\(\)/);
  const canvasCommit = readSource("lib/canvasVersionCommit.ts");
  assert.match(canvasCommit, /await writeFile\(metadata, input\.metadata\)/);
  assert.match(canvasCommit, /await rename\(metadata, input\.sidecarPath\);[\s\S]*await rename\(image, input\.imagePath\)/);
  // The pipelines that used to write files no longer touch the index themselves.
  for (const path of ["lib/generatePipeline.ts", "lib/multimodePipeline.ts", "routes/edit.ts"]) {
    assert.doesNotMatch(readSource(path), /writeFile\(/, `${path} commits through the engine, not by writing files`);
  }
});

test("favorite toggles stay browser-scoped and do not rebuild the global history index", () => {
  const source = readSource("routes/history.ts");
  const favoriteRoute = source.slice(source.indexOf('app.post("/api/history/favorite"'));
  assert.match(favoriteRoute, /WHERE browser_id = \?/);
  assert.match(favoriteRoute, /invalidateFavoriteOverlay\(\)/);
  assert.doesNotMatch(favoriteRoute, /invalidateHistoryIndex\(\)/);
});

