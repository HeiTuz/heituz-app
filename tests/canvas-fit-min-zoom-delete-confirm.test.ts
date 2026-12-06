import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasFitViewCall, canvasFitViewOptions } from "../ui/src/lib/canvasFitPadding.ts";
import { loadUiModule } from "./_renderUi.ts";

function withViewport<T>(phone: boolean, run: () => T): T {
  const globals = globalThis as { window?: unknown };
  const before = globals.window;
  globals.window = { matchMedia: (query: string) => ({ matches: phone && query.includes("680px") }) };
  try { return run(); } finally { globals.window = before; }
}

test("every fit call carries a lazy minZoom: 1 on a phone, 0.8 on a desktop", () => {
  const call = canvasFitViewCall();
  assert.ok("minZoom" in call && "padding" in call, "declared without reading the viewport");
  assert.equal(call.maxZoom, 1);
  assert.equal(withViewport(true, () => call.minZoom), 1);
  assert.equal(withViewport(false, () => call.minZoom), 0.8);
  assert.equal(withViewport(true, () => canvasFitViewOptions.minZoom), 1, "the fit button and the first fit use the same floor");
  assert.equal(withViewport(false, () => canvasFitViewOptions.minZoom), 0.8);
});

interface Node { id: string; data: { pendingRequestId: string | null } }
interface Harness {
  deleteNodesConfirmed(ids: string[]): Promise<void>;
  attachConfirmHost(): () => void;
  currentConfirm(): { kind: string } | null;
  settleConfirm(ok: boolean): void;
  state: { graphNodes: Node[]; deleteNodes?: (ids: string[]) => void };
}

// The bundle gets a stand-in store, so the confirm queue the helper asks through is the bundle's own and is driven from here.
async function harness(): Promise<Harness> {
  const mod = await loadUiModule<{ deleteNodesConfirmed: Harness["deleteNodesConfirmed"]; queue: Omit<Harness, "deleteNodesConfirmed" | "state">; store: { getState(): Harness["state"] } }>(`
    import { deleteNodesConfirmed } from "./ui/src/components/node-canvas/deleteNodesConfirmed";
    import * as queue from "./ui/src/lib/confirmQueue";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export { deleteNodesConfirmed, queue }; export const store = useAppStore;`);
  return { deleteNodesConfirmed: mod.deleteNodesConfirmed, ...mod.queue, state: mod.store.getState() };
}

function seed(h: Harness, runningId: string | null): string[][] {
  const calls: string[][] = [];
  h.state.graphNodes = ["a", "b"].map((id) => ({ id, data: { pendingRequestId: id === runningId ? "req-1" : null } }));
  h.state.deleteNodes = (ids) => { calls.push(ids); };
  return calls;
}

test("deleting a running node asks first; no keeps it, yes deletes it", async () => {
  const h = await harness();
  const detach = h.attachConfirmHost();
  try {
    const calls = seed(h, "b");
    const refused = h.deleteNodesConfirmed(["a", "b"]);
    assert.equal(h.currentConfirm()?.kind, "deleteRunningNodes");
    assert.deepEqual(calls, [], "nothing is deleted while the question is open");
    h.settleConfirm(false);
    await refused;
    assert.deepEqual(calls, []);
    const accepted = h.deleteNodesConfirmed(["b"]);
    h.settleConfirm(true);
    await accepted;
    assert.deepEqual(calls, [["b"]]);
  } finally { detach(); }
});

test("deleting an idle node asks nothing and deletes at once, leaving the undo toast as its safety net", async () => {
  const h = await harness();
  const detach = h.attachConfirmHost();
  try {
    const calls = seed(h, "b");
    await h.deleteNodesConfirmed(["a"]);
    assert.equal(h.currentConfirm(), null);
    assert.deepEqual(calls, [["a"]]);
  } finally { detach(); }
});

test("with no dialog host a running node is not deleted", async () => {
  const h = await harness();
  const calls = seed(h, "b");
  await h.deleteNodesConfirmed(["b"]);
  assert.deepEqual(calls, []);
});
