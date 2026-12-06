import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRealStorePage } from './_realStorePage.ts';
import type { AppState, GraphNode } from '../ui/src/store/storeTypes.ts';
import type { buildPaletteInsertion, normalizeTemplateGraph } from '../ui/src/lib/nodeStudioGraph.ts';
import type { updateNodeFalSize } from '../ui/src/lib/nodeImageOptions.ts';
import { canvasGraphToWorkflow } from '../shared/workflow/fromCanvas.ts';
import { imageQualityLabel } from '../ui/src/lib/imageQualityLabel.ts';

type Page = {
  useAppStore: { getState(): AppState; setState(state: Partial<AppState>): void };
  buildPaletteInsertion: typeof buildPaletteInsertion;
  normalizeTemplateGraph: typeof normalizeTemplateGraph;
  updateNodeFalSize: typeof updateNodeFalSize;
};
const page = () => loadRealStorePage<Page>(`
  export { useAppStore } from './ui/src/store/useAppStore';
  export { buildPaletteInsertion, normalizeTemplateGraph } from './ui/src/lib/nodeStudioGraph';
  export { updateNodeFalSize } from './ui/src/lib/nodeImageOptions';
`);
const add = (p: Page, commandType: string) => p.buildPaletteInsertion({
  graph: { nodes: [], edges: [] }, position: { x: 20, y: 30 }, commandType,
}).nodes[0];

test('the fal command creates its pinned model regardless of account defaults, and the retired models have no command', async () => {
  const p = await page();
  p.useAppStore.setState({ provider: 'grok', imageModel: 'grok-imagine-image-2.0' });
  for (const model of ['seedream-5-5']) {
    const node = add(p, `fal-${model}`);
    assert.ok(node);
    assert.equal(node.data.provider, 'fal');
    assert.equal(node.data.model, model);
    const size = 'fal:1:1:1.5K';
    assert.equal(node.data.size, size, 'Seedream 5.5 starts at 1.5K');
    assert.equal(node.data.workflowDraft?.requestOptions.size, size);
    assert.equal(node.data.workflowDraft?.requestOptions.format, 'png');
  }
  for (const retired of ['gpt-image-2-5-flare', 'gpt-image-2-5-sunburst', 'grok-imagine-image-2.0', 'nano-banana-2.1', 'seedream-5-0-pro']) {
    assert.equal(p.buildPaletteInsertion({ graph: { nodes: [], edges: [] }, position: { x: 0, y: 0 }, commandType: `fal-${retired}` }).nodes[0]?.data.provider === 'fal', false, retired);
  }
});

test('a subscription command stays on an account when fal is the panel default', async () => {
  const p = await page();
  p.useAppStore.setState({ provider: 'fal', imageModel: 'seedream-5-5' });
  const node = add(p, 'image-generate');
  assert.ok(node);
  assert.equal(node.data.provider, 'grok');
  assert.equal(node.data.model, 'grok-imagine-image-2.0');
  assert.equal(node.data.workflowDraft?.requestOptions.quality, 'medium', 'a new Grok account node starts at medium, the best xAI takes for 2.0');
  assert.equal(node.data.size, 'grok:1:1:2k', 'and at the 2k tier; only the ratio is the user\'s pick');
});

test('opening a legacy fal graph preserves its execution inputs and old model', async () => {
  const p = await page();
  const node: GraphNode = { id: 'old', type: 'imageNode', position: { x: 2, y: 3 }, data: {
    clientId: 'old', serverNodeId: null, parentServerNodeId: null, pendingRequestId: null, imageUrl: null, status: 'empty',
    provider: 'fal', model: 'nano-banana-2', prompt: 'a ceramic bowl', size: 'fal:1:1:1K', referenceImages: [],
  } };
  const graph = { nodes: [node], edges: [] };
  const opened = p.normalizeTemplateGraph(graph);
  assert.equal(opened.nodes[0]?.data.model, 'nano-banana-2');
  const persisted = (nodes: GraphNode[]) => ({ nodes: nodes.map(entry => ({ ...entry, x: entry.position.x, y: entry.position.y })), edges: [] });
  assert.deepEqual(canvasGraphToWorkflow(persisted(opened.nodes)), canvasGraphToWorkflow(persisted(graph.nodes)));
});

test('node size changes use its own model limits and retain one undo record', async () => {
  const p = await page(), node = add(p, 'fal-seedream-5-5');
  assert.ok(node);
  p.useAppStore.setState({ graphNodes: [node], graphEdges: [], graphHistoryPast: [], scheduleGraphSave() {} });
  assert.equal(p.updateNodeFalSize(node.id, 'fal:16:9:2K'), true);
  assert.equal(p.useAppStore.getState().graphNodes[0]?.data.size, 'fal:16:9:2K');
  assert.equal(p.updateNodeFalSize(node.id, 'fal:16:9:4K'), false);
  assert.equal(p.useAppStore.getState().graphHistoryPast.length, 1);
  assert.equal(p.useAppStore.getState().undoGraph(), true);
  assert.equal(p.useAppStore.getState().graphNodes[0]?.data.size, 'fal:1:1:1.5K');
});

test('Grok high displays auto while other model qualities keep their names', () => {
  const t = (key: string) => key;
  assert.equal(imageQualityLabel(t, { provider: 'grok', quality: 'high' }), 'quality.autoLabel');
  assert.equal(imageQualityLabel(t, { provider: 'fal', quality: 'high' }), 'quality.highLabel');
  assert.equal(imageQualityLabel(t, { provider: 'oauth', quality: 'high' }), 'quality.highLabel');
});
