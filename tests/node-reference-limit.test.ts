import assert from "node:assert/strict";
import { test } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import type { ModelCapability } from "../shared/capability/schema.ts";
import { maxReferences, selectModelCapability } from "../shared/capability/select.ts";
import { DEFAULT_NODE_REFERENCE_LIMIT, nodeReferenceLimit } from "../ui/src/lib/referenceLimits.ts";

/**
 * How many references a node takes (P5b S6): its own model's capability, with the node's edit source counted when it has one,
 * never above the configured cap. A model the list does not know keeps the old fixed five.
 */

const list = buildServerModelCapabilities(12).capabilities;
const find = (lane: string, model: string): ModelCapability => {
  const found = selectModelCapability(list, { lane, model });
  assert.ok(found, `${lane}/${model}`);
  return found;
};
const luna = find("oauth", "gpt-6-luna");
const kie = find("kie", "gpt-image-2-text-to-image");
const agy = find("agy", "nano-banana-2");
const panel = { provider: "oauth", imageModel: "gpt-6-luna", imageToolModel: null, referenceLimit: 12, modelCapabilities: list };

test("without a capability list, or for a model it does not know, a node takes five", () => {
  assert.equal(DEFAULT_NODE_REFERENCE_LIMIT, 5);
  assert.equal(nodeReferenceLimit({ ...panel, modelCapabilities: null }, { provider: "oauth", model: "gpt-6-luna" }), 5);
  assert.equal(nodeReferenceLimit({ ...panel, modelCapabilities: undefined }, {}), 5);
  assert.equal(nodeReferenceLimit(panel, { provider: "oauth", model: "a-model-nobody-listed" }), 5);
});

test("a node reads its own model's limit; a node with an edit source gives one slot of the edit limit to the source", () => {
  assert.equal(nodeReferenceLimit(panel, { provider: "oauth", model: "gpt-6-luna" }), Math.min(maxReferences(luna, false), 12));
  assert.equal(nodeReferenceLimit(panel, { provider: "oauth", model: "gpt-6-luna", parentServerNodeId: "n_parent" }), Math.min(maxReferences(luna, true), 12));
  assert.equal(nodeReferenceLimit(panel, { provider: "kie", model: "gpt-image-2-text-to-image" }), maxReferences(kie, false), "a model that takes no reference is a limit of zero, not five");
  assert.equal(maxReferences(kie, false), 0);
});

test("the node's own lane and model win over the workspace panel; what it leaves unset follows the panel", () => {
  assert.equal(nodeReferenceLimit(panel, { provider: "agy", model: "nano-banana-2" }), Math.min(maxReferences(agy, false), 12));
  assert.equal(nodeReferenceLimit({ ...panel, provider: "kie", imageModel: "gpt-image-2-text-to-image" }, {}), 0);
  assert.equal(nodeReferenceLimit(panel, {}), Math.min(maxReferences(luna, false), 12));
});

test("the configured cap still bounds a node: a capability can only tighten it", () => {
  assert.equal(nodeReferenceLimit({ ...panel, referenceLimit: 2 }, { provider: "oauth", model: "gpt-6-luna" }), 2);
  assert.equal(nodeReferenceLimit({ ...panel, referenceLimit: 2 }, { provider: "agy", model: "nano-banana-2" }), 2);
});
