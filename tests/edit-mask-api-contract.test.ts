import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectCallArguments } from "./_executionImportEdges.mjs";

const root = process.cwd();

function readSource(path) {
  return readFileSync(join(root, path), "utf8");
}

describe("edit mask API contract", () => {
  it("validates optional PNG alpha masks before provider calls", () => {
    const route = readSource("routes/edit.ts");
    assert.match(route, /mask: rawMask/);
    assert.match(route, /validateEditMask/);
    assert.match(route, /INVALID_EDIT_MASK_BASE64/);
    assert.match(route, /INVALID_EDIT_MASK_PNG/);
    assert.match(route, /EDIT_MASK_TOO_LARGE/);
    assert.match(route, /EDIT_MASK_NO_ALPHA/);
    assert.match(route, /EDIT_MASK_DIMENSION_MISMATCH/);
    assert.match(route, /maskPresent/);
    assert.match(route, /maskBytes/);
    assert.doesNotMatch(route, /rawMask[\s\S]{0,120}logEvent/);
  });

  it("routes validated masks through the Responses adapter as guided edits", () => {
    const route = readSource("routes/edit.ts");
    const adapter = readSource("lib/providers/adapters/openaiOperations.ts");
    const owner = "lib/providers/adapters/openaiExecution.ts";
    const calls = collectCallArguments(readSource(owner), owner, "editViaResponses", "executeOpenaiEdit");
    assert.equal(calls.length, 1);
    assert.match(calls[0][9], /mask: request\.mask/);
    assert.match(route, /mask: maskCheck\.mask/);
    assert.match(adapter, /mask guide/);
    assert.match(adapter, /input_image/);
    assert.match(adapter, /options\.mask/);
  });

  it("parses PNG IHDR metadata through a helper", () => {
    const png = readSource("lib/pngInfo.ts");
    assert.match(png, /export function parsePngInfo/);
    assert.match(png, /readUInt32BE\(16\)/);
    assert.match(png, /readUInt32BE\(20\)/);
    assert.match(png, /colorType/);
    assert.match(png, /hasPngAlphaChannel/);
  });
});
