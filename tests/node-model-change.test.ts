import test from 'node:test';
import assert from 'node:assert/strict';
import { withJobTrackingUi, type JobTrackingUiFixture } from './_jobTrackingUiFixture.ts';
import type { GraphNode } from '../ui/src/store/storeTypes.ts';
import { kieSizeOptions } from '../lib/kie/options.ts';
import { imageParts } from './_imageRequestFixture.ts';

/**
 * The node inspector's model pick moves the node's stored options with it (G17). One pick is one graph-history entry, so a single undo brings back both the model and its values. Restoring a graph is not a
 * change: the stored values stay as they are for the input check to judge before a run. (The fal models that took or dropped a quality
 * are retired; what the migration does with a quality is pinned in tests/model-controls-migrate.test.ts.)
 */

const GPT = 'gpt-image-2-text-to-image', SUNBURST = 'gpt-image-2-5-sunburst-text-to-image';

interface NodeData {
  clientId: string; serverNodeId: null; parentServerNodeId: null; pendingRequestId: null; imageUrl: null;
  status: import('../ui/src/store/storeTypes.ts').ImageNodeStatus; prompt: string; provider: string; model: string | null;
  size?: string; workflowDraft?: WorkflowDraft; video?: Record<string, unknown>;
}
type WorkflowDraft = {
  version: 1; presetIds: string[]; insertedPrompts: InsertedPrompt[]; promptMode: 'auto' | 'direct';
  requestOptions: Record<string, unknown>;
};
type InsertedPrompt = { id: string; name: string; text: string };
const draft = (requestOptions: Record<string, unknown>, over: Partial<WorkflowDraft> = {}): WorkflowDraft =>
  ({ version: 1, presetIds: [], insertedPrompts: [], promptMode: 'direct', requestOptions, ...over });

function setup(f: JobTrackingUiFixture, data: Partial<NodeData> = {}) {
  const store = f.runtime.useAppStore;
  const node: GraphNode = { id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, data: {
    clientId: 'image', serverNodeId: null, parentServerNodeId: null, pendingRequestId: null, imageUrl: null,
    status: 'empty', prompt: 'prompt', provider: 'kie', model: GPT, ...data,
  } };
  store.setState({
    locale: 'ko', provider: 'kie', imageModel: GPT, promptMode: 'direct',
    graphNodes: structuredClone([node]), graphEdges: [], graphHistoryPast: [], graphHistoryFuture: [],
  });
  return store;
}
/** The node's options read back the way the renderer and the step read them. */
const viewOf = (f: JobTrackingUiFixture, store: ReturnType<typeof setup>) =>
  f.runtime.nodeImageOptionView(store.getState().graphNodes[0].data, store.getState());
const dataOf = (store: ReturnType<typeof setup>) => store.getState().graphNodes[0].data;
const history = (store: ReturnType<typeof setup>) => store.getState().graphHistoryPast;

test('a restored graph keeps its saved values, a retired fal model included: reading it is not a model change', async () => {
  await withJobTrackingUi(async (f) => {
    const store = setup(f);
    const saved: GraphNode = { id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, data: {
      clientId: 'image', serverNodeId: null, parentServerNodeId: null, pendingRequestId: null, imageUrl: null,
      status: 'ready', prompt: 'prompt', provider: 'fal', model: 'gpt-image-2-5-flare', size: 'fal:1:1:1k',
      workflowDraft: draft({ quality: 'high', format: 'webp', size: 'fal:1:1:1k' }) } };
    store.setState({ graphNodes: [structuredClone(saved)], graphHistoryPast: [] });
    viewOf(f, store);
    assert.deepEqual(dataOf(store), saved.data, 'restore and render leave the stored inputs alone');

    assert.equal(history(store).length, 0, 'and record no history');
    assert.equal(f.requests.length, 0);
  });
});

test('picking the model the node already follows is not a change', async () => {
  await withJobTrackingUi(async (f) => {
    const store = setup(f, { model: null, workflowDraft: draft({ format: 'png', size: 'kie:1:1:1K' }) });
    assert.deepEqual(f.runtime.changeNodeModel('image', ''), [], 'an inherited node already follows the store model');
    assert.equal(history(store).length, 0);
    assert.equal(dataOf(store).model, null);
  });
});

test('a busy node, an unknown node and an unchanged model take no change at all', async () => {
  await withJobTrackingUi(async (f) => {
    for (const status of ['pending', 'reconciling'] as const) {
      const store = setup(f, { status });
      assert.deepEqual(f.runtime.changeNodeModel('image', SUNBURST), []);
      assert.equal(dataOf(store).model, GPT);
      assert.equal(history(store).length, 0);
    }
    const store = setup(f);
    assert.deepEqual(f.runtime.changeNodeModel('image', GPT), [], 'the same model again');
    assert.deepEqual(f.runtime.changeNodeModel('missing', SUNBURST), [], 'no such node');
    assert.equal(history(store).length, 0);
    assert.equal(f.requests.length, 0);
  });
});

test('a size and a format the new model spells differently move in the same pick as the model', async () => {
  await withJobTrackingUi(async (f) => {
    // KIE's Sunburst form takes 13 ratios; the plain model's 3:1 is not one of them, and the lane takes no format at all.
    const store = setup(f, { provider: 'kie', model: 'gpt-image-2-text-to-image', size: 'kie:3:1:2K',
      workflowDraft: draft({ format: 'png', size: 'kie:3:1:2K' }) });
    const changes = f.runtime.changeNodeModel('image', 'gpt-image-2-5-sunburst-text-to-image');
    assert.deepEqual(changes, [
      { field: 'format', from: 'png', to: null },
      { field: 'ratio', from: '3:1', to: '21:9' }, // the closest ratio the Sunburst list carries
    ]);
    const data = dataOf(store);
    assert.equal(data.model, 'gpt-image-2-5-sunburst-text-to-image');
    assert.equal(data.size, 'kie:21:9:2K', 'the node keeps its own size, moved to the new model\'s ratio');
    assert.equal(Object.hasOwn((data.workflowDraft as WorkflowDraft).requestOptions, 'format'), false);
    assert.equal((data.workflowDraft as WorkflowDraft).requestOptions.size, 'kie:21:9:2K');
    assert.equal(history(store).length, 1, 'model, size and options share one entry');
  });
});

test('a pick between KIE models respells the size for the new model, so the run keeps the ratio and tier the node shows', async () => {
  await withJobTrackingUi(async (f) => {
    for (const [fromModel, toModel, from, to, moved] of [
      [SUNBURST, GPT, 'kie-sunburst:21:9:1K', 'kie:21:9:1K', []],
      [GPT, SUNBURST, 'kie:21:9:2K', 'kie:21:9:2K', []],
      [GPT, SUNBURST, 'kie:16:9:1K:transparent', 'kie:16:9:1K:transparent', []],
      // The background goes with the size; GPT Image 2 takes it at 1K only, so the tier moves down and the notice says so.
      [SUNBURST, GPT, 'kie-sunburst:4:3:2K:transparent', 'kie:4:3:1K:transparent', [{ field: 'tier', from: '2K', to: '1K' }]],
    ] as const) {
      const store = setup(f, { provider: 'kie', model: fromModel, size: from, workflowDraft: draft({ size: from }) });
      const label = `${fromModel} -> ${toModel}: ${from}`;
      assert.deepEqual(f.runtime.changeNodeModel('image', toModel), moved, label);
      const data = dataOf(store);
      assert.equal(data.model, toModel, label);
      assert.equal(data.size, to, label);
      assert.equal((data.workflowDraft as WorkflowDraft).requestOptions.size, to, `${label}: the draft follows`);
      assert.ok(kieSizeOptions(data.size!, toModel), `${label}: the model takes the size it now holds`);
      // The request the engine builds from this node carries that size: it is not dropped and no 1:1 1K default stands in.
      assert.equal(imageParts({ provider: 'kie', model: toModel, size: data.size }).size, to, label);
      assert.equal(history(store).length, 1, `${label}: one history entry`);
    }
  });
});

test('the one-line notice names the moved values in every locale, and reads empty when nothing moved', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f); // the notice reads the dictionaries only; the node is here so the fixture state is the real one
    const one = [{ field: 'quality', from: 'high', to: null } as const];
    const two = [...one, { field: 'ratio', from: '3:1', to: '21:9' } as const];
    for (const locale of ['ko', 'en', 'zh-Hans', 'zh-Hant'] as const) {
      const t = (key: string, vars?: Record<string, string | number>) => f.runtime.translate(locale, key, vars);
      const note = f.runtime.modelChangeNotice(t, one);
      // Each locale really words the line itself: no key falls back to English.
      assert.doesNotMatch(note, /^workflow\./, `${locale}: the dictionary has the notice keys`);
      assert.ok(note.includes(t('workflow.modelChangeDropped')), `${locale}: a dropped value says so`);
      assert.match(note, /낮음|중간|높음|low|medium|high|低|中|高/i, `${locale}: the moved quality reads as its label`);
      // Two moves, one line: each pair is joined with the same separator the notice uses.
      assert.equal(f.runtime.modelChangeNotice(t, two), t('workflow.modelChangeNote', {
        changes: [f.runtime.modelChangeText(t, two[0]), f.runtime.modelChangeText(t, two[1])].join(', '),
      }));
    }
    assert.equal(f.runtime.modelChangeNotice((key) => f.runtime.translate('ko', key), []), '', 'nothing moved, nothing to say');
  });
});
