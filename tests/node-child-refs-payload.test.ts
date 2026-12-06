import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readStoreBundle } from "./_storeBundle.mjs";
import { nodeInputsOf } from "../ui/src/store/storeRunContext.ts";
import { imageParts } from "./_imageRequestFixture.ts";

const store = readStoreBundle();
const api = readFileSync("ui/src/lib/nodeApi.ts", "utf-8");
const refs = readFileSync("ui/src/lib/nodeRefStorage.ts", "utf-8");

describe("node child reference payload contract", () => {
  it("sends node references even when parentNodeId is present", () => {
    // The images the app holds for a node travel as `nodeInputs`, next to (not instead of) the parent the action chose.
    assert.match(store, /nodeInputs: nodeInputsOf\(clicked\.graphNodes, \[clientId\], \{ \[clientId\]: \{ size: options\.sizeOverride, parentNodeId: options\.parentServerNodeIdOverride \} \}\)/);
    const node = { id: "n", data: { referenceImages: ["data:image/png;base64,AAA", "data:image/png;base64,BBB"] } } as never;
    assert.deepEqual(nodeInputsOf([node], ["n"], { n: { parentNodeId: "parent-1" } }),
      { n: { references: ["data:image/png;base64,AAA", "data:image/png;base64,BBB"], parentNodeId: "parent-1" } });
    assert.deepEqual(nodeInputsOf([node], ["n"]), { n: { references: ["data:image/png;base64,AAA", "data:image/png;base64,BBB"] } });
    assert.doesNotMatch(store, /nodeRefs\.length && !effectiveParentServerNodeId/);
  });

  it("declares explicit node context and search policy on node requests", () => {
    assert.match(api, /contextMode\?: "parent-plus-refs" \| "parent-only" \| "ancestry"/);
    assert.match(api, /searchMode\?: "off" \| "auto" \| "on"/);
    assert.match(api, /webSearchEnabled\?: boolean/);
    // The engine builds the request body now (lib/engine/request/imageBody.ts); the policy is read off the real builder.
    const on = imageParts({}, { webSearchEnabled: true }).base;
    assert.equal(on.contextMode, "parent-plus-refs");
    assert.equal(on.searchMode, "on");
    assert.equal(on.webSearchEnabled, true);
    const off = imageParts({}, { webSearchEnabled: false }).base;
    assert.equal(off.searchMode, "off");
    assert.equal(off.webSearchEnabled, false);
  });

  it("persists node-local refs outside sanitized graph payload", () => {
    assert.match(refs, /STORAGE_KEY = "imggen2\.nodeRefs\.v1"/);
    assert.match(store, /loadNodeRefs\(session\.id, n\.id\)/);
    assert.match(store, /saveNodeRefs\(sessionId, clientId, refs\)/);
  });

  it("compresses generated-image references before reusing them for i2i", () => {
    assert.match(store, /async function compressReferenceSource\(src: string,\s*filename = "reference\.png"\)/);
    assert.match(store, /new File\(\[blob\], filename, \{ type: blob\.type \|\| "image\/png" \}\)/);
    assert.match(store, /compressToBase64\(file,\s*\{[\s\S]*preserveTransparency:\s*false/);
    assert.match(store, /dataUrl = await compressReferenceSource\(\s*resolveModelReferenceSrc\(cur\),\s*cur\.canvasSourceFilename \|\| cur\.filename \|\| "current-reference\.png",?\s*\)/);
    assert.match(store, /const dataUrl = await compressReferenceSource\(sourceUrl,\s*"node-reference\.png"\)/);
    assert.doesNotMatch(store, /useCurrentAsReference:[\s\S]*?readAsDataURL\(blob\);[\s\S]*?addedCurrentAsRef/);
  });
});
