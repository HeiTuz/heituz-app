import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectCallArguments } from "./_executionImportEdges.mjs";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

describe("oauth proxy edit mask contract", () => {
  it("uses the Responses adapter for route-level mask-guided edits", () => {
    const route = readSource("routes/edit.ts");
    const adapter = readSource("lib/providers/adapters/openaiOperations.ts");
    const owner = "lib/providers/adapters/openaiExecution.ts";
    const calls = collectCallArguments(readSource(owner), owner, "editViaResponses", "executeOpenaiEdit");
    assert.equal(calls.length, 1);
    assert.match(calls[0][9], /mask: request\.mask/);
    assert.match(route, /mask: maskCheck\.mask/);
    assert.match(adapter, /mask guide/);
  });
});
