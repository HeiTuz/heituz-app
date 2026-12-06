import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * Source contract of the generate node's image input sockets (U7). Behaviour is pinned in tests/image-input-slots*.test.ts and
 * ui/e2e/node-image-inputs.spec.ts; this only keeps the three wiring facts that a refactor could silently drop.
 */

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("image input sockets", () => {
  const sockets = read("ui/src/components/node-canvas/NodeSocket.tsx");
  const count = read("ui/src/components/node-canvas/NodeInputCount.tsx");
  const node = read("ui/src/components/ImageNode.tsx");

  it("draws one img socket per shown slot and no source or references socket", () => {
    assert.match(sockets, /shownInputCount\(/);
    assert.match(sockets, /id=\{imgHandleOf\(slot\)\}/);
    assert.doesNotMatch(sockets, /id="source-in"/);
    assert.doesNotMatch(sockets, /t\("node\.socketSource"\)|t\("node\.socketRefs"\)/);
  });

  it("marks img1 as the original with the translated badge, and the input count goes through the confirming setter", () => {
    assert.match(sockets, /usesOriginalSlot\(/);
    assert.match(sockets, /t\("node\.socketOriginal"\)/);
    assert.match(count, /t\("node\.inputCountLabel"\)/);
    assert.match(count, /setNodeInputCount\(id,/);
  });

  it("is placed in the generate node, which stays within the 500-line component limit", () => {
    assert.match(node, /<ImageInputSockets id=\{id\} data=\{d\} \/>/);
    assert.match(node, /<NodeInputCount id=\{id\} data=\{d\}\/>/);
    assert.ok(node.split("\n").length <= 500, `ImageNode.tsx is ${node.split("\n").length} lines`);
  });
});
