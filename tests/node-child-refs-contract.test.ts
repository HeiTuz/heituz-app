import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readStoreBundle } from "./_storeBundle.mjs";
import { nodeServerSource } from "./_nodeServerSource.ts";
import { collectCallArguments } from "./_executionImportEdges.mjs";

const store = readStoreBundle();
const imageNode = readFileSync("ui/src/components/ImageNode.tsx", "utf-8");
const nodes = (readFileSync("routes/nodes.ts", "utf-8") + nodeServerSource() + readFileSync("lib/nodeValidation.ts", "utf-8"));

describe("child node references contract", () => {
  it("does not block child node references in the frontend", () => {
    assert.doesNotMatch(store, /parentServerNodeId\) \{\s*get\(\)\.showToast\(t\("node\.nodeRefsUnsupportedForEdit"/);
    assert.match(imageNode, /const canAttachRefs = !isBusy && refs\.length < refLimit/);
    assert.doesNotMatch(imageNode, /MAX_NODE_REFS/, "the limit comes from the model's capability, not a constant");
    assert.match(imageNode, /nodeReferenceLimit\(s, d\)/);
    assert.match(imageNode, /node\.nodeRefsUsedWithParent/);
  });

  it("does not reject parentNodeId plus references in the node route", () => {
    assert.doesNotMatch(nodes, /NODE_REFS_UNSUPPORTED_FOR_EDIT/);
    const owner = "lib/providers/adapters/openaiExecution.ts";
    const calls = collectCallArguments(readFileSync(owner, "utf8"), owner, "editViaResponses", "executeOpenaiNode");
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2], "parentB64");
    assert.match(calls[0][9], /references: refsForRequest/);
  });

  it("forwards edit references after the parent image and before text", () => {
    const ops = readFileSync("lib/providers/adapters/openaiOperations.ts", "utf-8");
    assert.match(ops, /Array\.isArray\(options\.references\) \? options\.references : \[\]/);
    const parent = ops.indexOf("image_url: `data:image/jpeg;base64,${imageForRequest.b64}`");
    const refs = ops.indexOf("...referenceImages.map(");
    const text = ops.indexOf('{ type: "input_text", text: buildEditTextPrompt(prompt, mode');
    assert.ok(parent > 0 && parent < refs && refs < text, "parent image, then references, then text");
  });

  it("logs only reference counts for edit reference requests", () => {
    assert.match(nodes, /const generateReferenceDiagnostics = operation === "generate" \? referenceDiagnostics : \[\]/);
  });
});
