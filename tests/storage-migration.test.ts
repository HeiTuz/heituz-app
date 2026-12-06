import test from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectGeneratedStorage } from "../lib/storageMigration.ts";

async function withTempDirs(fn) {
  const rootDir = await mkdtemp(join(tmpdir(), "imggen2-migrate-root-"));
  const targetDir = await mkdtemp(join(tmpdir(), "imggen2-migrate-target-"));
  try {
    return await fn({ rootDir, targetDir });
  } finally {
    await rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await rm(targetDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeCtx(rootDir, targetDir) {
  return {
    rootDir,
    config: {
      storage: {
        generatedDir: targetDir,
      },
    },
  };
}

test("an empty or missing library is a normal state with no legacy fields", async () => {
  await withTempDirs(async ({ rootDir, targetDir }) => {
    const empty = await inspectGeneratedStorage(makeCtx(rootDir, targetDir));
    assert.equal(empty.state, "ok");
    assert.equal(empty.targetExists, true);
    assert.equal(empty.targetFileCount, 0);
    assert.equal("messageKind" in empty, false);
    assert.equal("legacySources" in empty, false);

    const missing = await inspectGeneratedStorage(makeCtx(rootDir, join(rootDir, "not-created")));
    assert.equal(missing.state, "ok");
    assert.equal(missing.targetExists, false);

    await writeFile(join(targetDir, "a.png"), "a");
    assert.equal((await inspectGeneratedStorage(makeCtx(rootDir, targetDir))).targetFileCount, 1);
  });
});
