import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

describe("comfy CLI surface", () => {
  const source = read("bin/commands/comfy.ts");

  it("registers every workflow action", () => {
    for (const action of ["ls", "inspect", "add", "rm"]) {
      assert.match(source, new RegExp(`\\b${action}: workflow`, "i"), `workflow ${action} must be wired`);
    }
  });

  it("detects the workflow file format from bytes, not the extension", () => {
    // Someone who saved a ComfyUI PNG as .json should still get a working
    // registration, and a .png that is really JSON must not be mishandled.
    assert.match(source, /89504e470d0a1a0a/, "PNG signature check");
    assert.match(source, /subarray\(0, 8\)\.toString\("hex"\)/);
  });

  it("never resolves an ambiguous binding by guessing, even with --yes", () => {
    // Two CLIPTextEncode nodes is the ordinary shape and nothing in the graph
    // separates positive from negative. A wrong guess swaps the prompts
    // silently and reads later as "the model ignores my prompt".
    const addFn = source.slice(source.indexOf("async function workflowAdd"));
    assert.match(addFn, /unresolved\.length > 0/, "ambiguity must be checked");
    assert.match(addFn, /ambiguous bindings/, "refusal names the fields");
    assert.match(addFn, /workflow inspect/, "refusal points at the inspect command");

    // --yes may only accept candidates that were ALREADY unambiguous: it must
    // not appear in the branch that decides whether unresolved fields block.
    const guard = addFn.slice(addFn.indexOf("const unresolved"), addFn.indexOf("if (!bind.prompt"));
    assert.doesNotMatch(guard, /args\.yes/, "--yes must not bypass ambiguity");
  });

  it("requires an id and a prompt/output binding before it will register", () => {
    assert.match(source, /--id is required/);
    assert.match(source, /a prompt binding and an output node are required/);
  });

  it("supports media kind and keeps video workflows catalog-only", () => {
    assert.match(source, /--kind image\|video/);
    assert.match(source, /mediaKind/);
    assert.match(source, /catalog-only: ComfyUI video execution is not supported yet/);
  });

  it("prints workflow labels and model-level lock status", () => {
    const models = read("bin/commands/models.ts");
    assert.match(models, /label: "label"/);
    assert.match(models, /label: "model-status"/);
    assert.match(models, /item\.executable \? "ready" : "locked"/);
  });
});
