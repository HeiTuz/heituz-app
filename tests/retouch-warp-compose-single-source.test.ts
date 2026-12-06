import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const dir = new URL("../ui/src/lib/retouch/", import.meta.url);

/** The files under ui/src/lib/retouch (any depth) that define `name` as an exported function or const. */
function definitionsOf(name: string, base: URL = dir, prefix = ""): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let)\\s+${name}\\b`);
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...definitionsOf(name, new URL(`${entry.name}/`, base), `${prefix}${entry.name}/`));
    else if (/\.tsx?$/.test(entry.name) && pattern.test(readFileSync(new URL(entry.name, base), "utf8"))) found.push(`${prefix}${entry.name}`);
  }
  return found;
}

describe("the recipe to warp map mapping has one definition", () => {
  it("defines composeRecipeWarp only in warpMap.ts, the one that passes recipe.otherFaces", () => {
    // A second copy (a cache module, a renderer helper) that calls composeWarp(recipe.body, recipe.face, ...) would drop
    // every face but the selected one without any compile or merge error. Import the one from warpMap.ts instead.
    assert.deepEqual(definitionsOf("composeRecipeWarp"), ["warpMap.ts"]);
  });
});
