import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { join, resolve } from "node:path";
import { resolveElementRefPath } from "../lib/elementCompiler.ts";

describe("resolveElementRefPath", () => {
  const root = resolve("/library/generated");

  it("resolves a stored relative path against the storage folder, not the process cwd", () => {
    assert.equal(resolveElementRefPath(root, "hero.png"), join(root, "hero.png"));
    assert.equal(resolveElementRefPath(root, " sub/hero.png "), join(root, "sub", "hero.png"));
  });

  it("refuses a relative path that leaves the storage folder", () => {
    for (const path of ["../hero.png", "sub/../../hero.png", "..", ".", "", "  "]) {
      assert.equal(resolveElementRefPath(root, path), null, path);
    }
  });

  it("passes an absolute path through as stored", () => {
    assert.equal(resolveElementRefPath(root, resolve("/elsewhere/hero.png")), resolve("/elsewhere/hero.png"));
  });
});
