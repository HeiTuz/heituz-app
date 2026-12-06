import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BUILD_ARTIFACTS, buildArtifactsMessage, missingBuildArtifacts } from "../scripts/lib/testBuildCheck.mjs";

/** The test runner stops before it starts when the build outputs the tests read are missing, and names them with the command that makes each. */

const roots: string[] = [];
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const tree = (files: readonly string[]): string => {
  const root = mkdtempSync(join(tmpdir(), "imggen2-build-check-"));
  roots.push(root);
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
};

test("a tree with no build outputs reports every one, each with its command", () => {
  const root = tree([]);
  assert.deepEqual(missingBuildArtifacts(root).map((artifact) => artifact.file), BUILD_ARTIFACTS.map((artifact) => artifact.file));
  const message = buildArtifactsMessage(root)!;
  for (const artifact of BUILD_ARTIFACTS) {
    assert.ok(message.includes(artifact.file), artifact.file);
    assert.ok(message.includes(`scripts/isolated.sh ${artifact.command}`), artifact.command);
  }
});

test("only the missing outputs are reported", () => {
  const root = tree(BUILD_ARTIFACTS.filter((artifact) => artifact.command !== "npm run build:cli").map((artifact) => artifact.file));
  assert.deepEqual(missingBuildArtifacts(root).map((artifact) => artifact.command), ["npm run build:cli"]);
});

test("a built tree is not reported", () => {
  const root = tree(BUILD_ARTIFACTS.map((artifact) => artifact.file));
  assert.deepEqual(missingBuildArtifacts(root), []);
  assert.equal(buildArtifactsMessage(root), null);
});

test("the artifacts the runner checks are the ones the build commands write", () => {
  assert.deepEqual(BUILD_ARTIFACTS.map((artifact) => artifact.command).sort(), ["npm run build:cli", "npm run build:server", "npm run ui:build"]);
});
