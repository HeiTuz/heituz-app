import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * A batch run leaves out the nodes that are not image runs (a video node, a split node, a pick node), and says how many it left out: a batch that ran fewer nodes than
 * were chosen must never look as if it ran them all. The counting and the choice of words is a pure function (ownRunNotice); the hook that draws the run buttons
 * shows what it says. The words themselves are not pinned: the facts are (which kind of notice, which count, whether anything was run).
 */

type Notice = { kind: string; count?: number } | null;
interface Page {
  skips(nodes: unknown[]): { video: number; split: number; pick: number };
  notice(skips: { video: number; split: number; pick: number }, anythingRuns: boolean): Notice;
  batch(nodes: unknown[], edges: unknown[]): { toasts: Array<[string, boolean | undefined]>; runs: unknown[][] };
}

const load = () => loadUiModule<Page>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { ownRunNotice, ownRunSkips } from "./ui/src/lib/splitNodeRunGuard";
  import { useConfirmedNodeBatchRun } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
  import { translate } from "./ui/src/i18n/translate";
  export const skips = (nodes) => ownRunSkips(nodes);
  export const notice = (counts, anythingRuns) => ownRunNotice(counts, anythingRuns);
  export function batch(nodes, edges) {
    const toasts = [], runs = [];
    Object.assign(useAppStore.getState(), { graphNodes: nodes, graphEdges: edges, locale: "en", nodeBatchRunning: false, nodeRunPlan: null,
      showToast: (message, isError) => toasts.push([message, isError]), runNodeScoped: (...args) => { runs.push(args); return Promise.resolve(); } });
    let run;
    function Probe() { run = useConfirmedNodeBatchRun(); return null; }
    renderToStaticMarkup(createElement(Probe));
    run("needed", "all");
    return { toasts, runs, say: (key, vars) => translate("en", key, vars) };
  }
`);

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { prompt: "p", status: "empty", ...data } });
const image = (id: string) => node(id, "imageNode");
const layers = (id: string) => node(id, "layersNode", { nodeType: "image-layers" });
const segment = (id: string) => node(id, "segmentNode", { nodeType: "image-segment" });
const pick = (id: string) => node(id, "pickNode", { nodeType: "image-pick" });
const video = (id: string) => node(id, "videoNode", { nodeType: "video-generate" });

test("the nodes a batch leaves out are counted by kind, and nothing is said when none were", async () => {
  const ui = await load();
  assert.deepEqual(ui.skips([image("a"), layers("l"), segment("s"), pick("p"), pick("q"), video("v")]), { video: 1, split: 2, pick: 2 });
  assert.equal(ui.notice({ video: 0, split: 0, pick: 0 }, true), null);
  assert.equal(ui.notice({ video: 0, split: 0, pick: 0 }, false), null);
});

test("when other nodes still run, the count of those left out is told; when nothing is left, the one kind that was chosen says why, and a mix says the count", async () => {
  const ui = await load();
  assert.deepEqual(ui.notice({ video: 0, split: 1, pick: 2 }, true), { kind: "skipped", count: 3 });
  assert.deepEqual(ui.notice({ video: 1, split: 0, pick: 0 }, true), { kind: "skipped", count: 1 });
  assert.deepEqual(ui.notice({ video: 2, split: 0, pick: 0 }, false), { kind: "onlyVideo" });
  assert.deepEqual(ui.notice({ video: 0, split: 2, pick: 0 }, false), { kind: "onlySplit" });
  assert.deepEqual(ui.notice({ video: 0, split: 0, pick: 1 }, false), { kind: "onlyPick" });
  assert.deepEqual(ui.notice({ video: 0, split: 1, pick: 1 }, false), { kind: "skipped", count: 2 });
});

test("the run buttons tell how many split and pick nodes were left out of a batch that still runs, and what happened when nothing could run", async () => {
  const ui = await load();
  const mixed = ui.batch([image("a"), layers("l"), pick("p"), pick("q")], []);
  assert.equal(mixed.runs.length, 1, "the image node is run");
  assert.equal(mixed.toasts.length, 1);
  assert.match(mixed.toasts[0]![0], /3/, "the count of the nodes left out");
  // Only a pick node: nothing runs, and the toast is the pick node's own refusal, never the generic "nothing to run".
  const only = ui.batch([pick("p")], []);
  assert.deepEqual([only.runs.length, only.toasts.length], [0, 1]);
  const generic = ui.batch([], []);
  assert.deepEqual([generic.runs.length, generic.toasts.length], [0, 1]);
  assert.notEqual(only.toasts[0]![0], generic.toasts[0]![0], "a pick node alone is told apart from an empty selection");
  // Nothing to leave out: no word about it.
  const plain = ui.batch([image("a"), image("b")], []);
  assert.deepEqual([plain.runs.length, plain.toasts.length], [1, 0]);
});
