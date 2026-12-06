import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_OUT, generate } from "../scripts/retouch-golden/genTables.mjs";

// Run `node --import tsx scripts/retouch-golden/genTables.mjs` after a change to the TypeScript tables, then commit generated.rs.
test("the committed Rust reference tables are a fresh generation of the TypeScript tables", async () => {
  assert.equal(readFileSync(DEFAULT_OUT, "utf8"), await generate());
});
