import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * Where the prompt builder and the prompt library put a prompt (ui/src/lib/promptInsertTarget.ts, plan v2 M11): the composer on the create
 * screen, the one selected node in the workflow screen, and "nothing to put it in" when no node can take it. The store is a stand-in with
 * the node list and the node store's own prompt action, so the test sees what the write is, not how the store saves it.
 */

interface Node { id: string; selected?: boolean; type?: string; data: Record<string, unknown> }
interface Target { kind: string; nodeId?: string; prompt?: string; reason?: string }
interface Module {
  insertTargetOf(workflowScreen: boolean, nodes: Node[]): Target | undefined;
  write(target: Target, text: string, how: "append" | "replace"): void;
  writes: Array<[string, string]>;
}

async function load(): Promise<Module> {
  return loadUiModule<Module>(`
    import { insertTargetOf, putPromptInNode } from "./ui/src/lib/promptInsertTarget.ts";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export const writes = [];
    useAppStore.getState().updateNodePrompt = (id, text) => { writes.push([id, text]); };
    export { insertTargetOf };
    export const write = putPromptInNode;`);
}

const image = (id: string, over: Partial<Node> = {}): Node => ({ id, type: "imageNode", data: { prompt: "a quiet harbour", status: "idle" }, ...over });

test("outside the workflow screen there is no target: the composer takes the prompt", async () => {
  const { insertTargetOf } = await load();
  assert.equal(insertTargetOf(false, [image("a", { selected: true })]), undefined);
});

test("one selected node that can take a prompt is the target, with the prompt it holds now", async () => {
  const { insertTargetOf } = await load();
  assert.deepEqual(insertTargetOf(true, [image("a"), image("b", { selected: true })]), { kind: "node", nodeId: "b", prompt: "a quiet harbour" });
});

test("nothing selected, or several, asks for a node first", async () => {
  const { insertTargetOf } = await load();
  assert.deepEqual(insertTargetOf(true, []), { kind: "blocked", reason: "noSelection" });
  assert.deepEqual(insertTargetOf(true, [image("a"), image("b")]), { kind: "blocked", reason: "noSelection" });
  assert.deepEqual(insertTargetOf(true, [image("a", { selected: true }), image("b", { selected: true })]), { kind: "blocked", reason: "noSelection" });
});

test("a running node, and a node with no prompt of its own, cannot take one", async () => {
  const { insertTargetOf } = await load();
  assert.deepEqual(insertTargetOf(true, [image("a", { selected: true, data: { prompt: "x", status: "pending" } })]), { kind: "blocked", reason: "noPrompt" });
  assert.deepEqual(insertTargetOf(true, [image("a", { selected: true, data: { prompt: "x", status: "reconciling" } })]), { kind: "blocked", reason: "noPrompt" });
  for (const [type, nodeType] of [["layersNode", "image-layers"], ["segmentNode", "image-segment"]] as const) {
    assert.deepEqual(insertTargetOf(true, [image("s", { selected: true, type })]), { kind: "blocked", reason: "noPrompt" }, `${type} by its renderer`);
    assert.deepEqual(insertTargetOf(true, [image("s", { selected: true, data: { prompt: "x", status: "idle", nodeType } })]), { kind: "blocked", reason: "noPrompt" }, `${type} by its stored type`);
  }
});

test("a prompt is added after what the node says, with a blank line between, or put in its place; an empty node just takes it", async () => {
  const module = await load();
  const target = { kind: "node", nodeId: "a", prompt: "first line  \n" };
  module.write(target, "second", "append");
  module.write(target, "only", "replace");
  module.write({ kind: "node", nodeId: "b", prompt: "   " }, "third", "append");
  assert.deepEqual(module.writes, [["a", "first line\n\nsecond"], ["a", "only"], ["b", "third"]]);
});
