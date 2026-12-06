import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MANIFESTS, misplaced, readShards } from "../scripts/ui/shard-manifests.mjs";
import { loadOwnership } from "../scripts/ui/lib/ownership.mjs";

// The radius and gradient manifests are one shard file per owning bundle, so parallel bundles never edit the same lines.
// A row sits in the shard of the bundle that owns its CSS file (scripts/ui/ownership.json); a rule moved to a file another bundle
// owns needs the integrator to run `node scripts/ui/shard-manifests.mjs --write`.
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ownership = loadOwnership(join(root, "scripts/ui/ownership.json"));

test("every manifest row sits in the shard of the bundle that owns its file", () => {
  assert.deepEqual(misplaced(ownership), []);
});

test("the old single radius manifest is gone and every shard is a named, non-empty row list", () => {
  assert.ok(!existsSync(join(root, "tests/fixtures/contracts/radius-scale.manifest.json")));
  for (const manifest of MANIFESTS) {
    const shards = readShards(manifest.dir);
    assert.ok(shards.length > 1, `${manifest.name} has no shards`);
    for (const { shard, rows } of shards) {
      assert.ok(shard === ownership.shardFallback || ownership.bundles[shard], `${manifest.name}/${shard}.json is not a bundle id`);
      assert.ok(Array.isArray(rows) && rows.length > 0, `${manifest.name}/${shard}.json is empty`);
    }
  }
});

test("shard files end with a newline and are stable under a rewrite (no hand-formatting drift)", () => {
  for (const manifest of MANIFESTS) {
    for (const { shard, rows } of readShards(manifest.dir)) {
      const text = readFileSync(join(manifest.dir, `${shard}.json`), "utf8");
      assert.equal(text, JSON.stringify(rows, null, 2) + "\n", `${manifest.name}/${shard}.json is not in canonical form`);
    }
  }
});
