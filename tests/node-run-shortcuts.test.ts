import assert from "node:assert/strict";
import { it } from "node:test";
import { nodeRunChord } from "../ui/src/lib/nodeStudioKeyboard.ts";

const key = { key: "Enter", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
it("only modifier combinations trigger graph execution and selection", () => {
  assert.equal(nodeRunChord(key), null);
  assert.equal(nodeRunChord({ ...key, ctrlKey: true }), "missing-only");
  assert.equal(nodeRunChord({ ...key, metaKey: true }), "missing-only");
  assert.equal(nodeRunChord({ ...key, ctrlKey: true, altKey: true }), "regenerate-all");
  assert.equal(nodeRunChord({ ...key, metaKey: true, key: "a" }), "select-all");
  assert.equal(nodeRunChord({ ...key, ctrlKey: true, shiftKey: true }), null);
  for (const value of ["n", "w", "q", ".", "ㅁ"]) assert.equal(nodeRunChord({ ...key, key: value }), null);
});
