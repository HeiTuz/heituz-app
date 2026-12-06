import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The node's Generate, regenerate and new-variation buttons (P5b S6) ask in the app's dialog first, the first generation of an
 * empty node included, and send nothing unless the answer is yes. The hook that holds them is called inside a render, and its
 * handlers are pressed outside it, against the real confirmation queue and a store that records which action was started.
 */

interface Actions { onGenerate(): void; onRegenerateInPlace(): void; onNewVariation(): void }
interface Dialog { variant: string; count: number; rows: Array<Record<string, unknown>> }
interface Rendered {
  setState(patch: Record<string, unknown>): void;
  actions(id: string): Actions;
  attachConfirmHost(): () => void;
  currentConfirm(): Dialog | null;
  settleConfirm(ok: boolean): void;
}

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useNodeRunActions } from "./ui/src/components/node-canvas/useNodeRunActions.ts";
    export { attachConfirmHost, currentConfirm, settleConfirm } from "./ui/src/lib/confirmQueue.ts";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export function actions(id) {
      let got;
      function Probe() { got = useNodeRunActions(id); return null; }
      renderToStaticMarkup(createElement(Probe));
      return got;
    }`);
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const node = (id: string, data: Record<string, unknown> = {}) => ({ id, type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: id, status: "empty", prompt: "a harbour at dawn", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", referenceImages: [], ...data } });

async function setup(nodes = [node("img")]) {
  const ui = await load();
  const started: string[] = [];
  ui.setState({ quality: "high", provider: "oauth", imageModel: "gpt-6-luna", videoModelSelected: false, getResolvedSize: () => "1024x1024", graphNodes: nodes,
    generateNode: async (id: string) => { started.push(`generate:${id}`); },
    generateNodeInPlace: async (id: string) => { started.push(`in-place:${id}`); },
    generateNodeVariation: async (id: string) => { started.push(`variation:${id}`); } });
  return { ui, started, actions: ui.actions("img") };
}

test("the first generation of an empty node asks first; a no sends nothing, a yes starts it once", async () => {
  const { ui, started, actions } = await setup();
  const detach = ui.attachConfirmHost();
  actions.onGenerate();
  const dialog = ui.currentConfirm();
  assert.equal(dialog?.variant, "execute");
  assert.equal(dialog?.count, 1);
  assert.deepEqual(dialog?.rows.map((row) => [row.nodeId, row.provider, row.model, row.prompt]), [["img", "oauth", "gpt-6-luna", "a harbour at dawn"]]);
  ui.settleConfirm(false);
  await flush();
  assert.deepEqual(started, [], "cancel sends nothing");
  actions.onGenerate();
  ui.settleConfirm(true);
  await flush();
  assert.deepEqual(started, ["generate:img"]);
  detach();
});

test("a second press while the dialog is open does not queue a second question or a second run", async () => {
  const { ui, started, actions } = await setup();
  const detach = ui.attachConfirmHost();
  actions.onGenerate();
  actions.onGenerate();
  actions.onRegenerateInPlace();
  ui.settleConfirm(true);
  await flush();
  assert.equal(ui.currentConfirm(), null, "nothing else was queued behind it");
  assert.deepEqual(started, ["generate:img"]);
  detach();
});

test("regenerate and new variation ask too; a node waiting on a credit check does not ask to generate, but a new variation still does", async () => {
  const credit = node("img", { status: "error", pendingExecution: { credit: { submissionAttempted: true } } });
  const { ui, started, actions } = await setup([credit]);
  const detach = ui.attachConfirmHost();
  actions.onRegenerateInPlace();
  assert.equal(ui.currentConfirm(), null, "already confirmed where the credit was quoted");
  await flush();
  assert.deepEqual(started, ["in-place:img"]);
  actions.onGenerate();
  await flush();
  assert.deepEqual(started, ["in-place:img", "generate:img"]);
  actions.onNewVariation();
  assert.equal(ui.currentConfirm()?.variant, "execute");
  ui.settleConfirm(true);
  await flush();
  assert.deepEqual(started, ["in-place:img", "generate:img", "variation:img"]);
  detach();
});

test("with no dialog on screen nothing is started", async () => {
  const { started, actions } = await setup();
  actions.onGenerate();
  actions.onNewVariation();
  await flush();
  assert.deepEqual(started, []);
});
