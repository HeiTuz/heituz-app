import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
const compiled = await build({ stdin: { contents: 'export * from "./ui/src/lib/workflowPrompt.ts";', resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
const api = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
stop();
const defaults = { engine: 'codex', model: 'fake-default', models: { codex: 'fake-default' } };
function fixture(spread) {
  const writer = { id: 'mpw', type: 'mpwNode', position: { x: 300, y: 0 }, data: { nodeType: 'mpw', prompt: '', mpwEnabled: true, ...(spread ? { mpwVariation: { spread } } : {}) } };
  const gen = (id) => ({ id, type: 'imageNode', position: { x: 600, y: 0 }, data: { prompt: '', model: 'seedream-5-0-pro', provider: 'fal' } });
  return { nodes: [{ id: 'text', type: 'textNode', position: { x: 0, y: 0 }, data: { nodeType: 'text-input', prompt: 'a quiet harbour' } }, writer, gen('g1'), gen('g2')],
    edges: [{ id: 'a', source: 'text', target: 'mpw', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' },
      { id: 'b', source: 'mpw', target: 'g1', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' }, { id: 'c', source: 'mpw', target: 'g2', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' }] };
}
async function requestsFor(graph, target) {
  const requests = [];
  await api.resolveWorkflowPrompt(graph.nodes, graph.edges, target, { defaults, target: { provider: 'fal', model: 'seedream-5-0-pro' }, signal: new AbortController().signal, enhance: async request => { requests.push(request); return { finalPrompt: 'Final only' }; } });
  return requests[0];
}
test('the target image model and the writer-level staging spread reach the writer, per prompt', async () => {
  const graph = fixture('wide');
  const first = await requestsFor(graph, 'g1'), second = await requestsFor(graph, 'g2');
  assert.deepEqual(first.target, { provider: 'fal', model: 'seedream-5-0-pro' });
  assert.deepEqual(first.variation, { index: 1, count: 2, spread: 'wide' });
  assert.deepEqual(second.variation, { index: 2, count: 2, spread: 'wide' });
});
test('no spread setting means no variation, and a self-expanding target still runs an explicit writer', async () => {
  const request = await requestsFor(fixture(undefined), 'g1');
  assert.equal(request.variation, undefined);
  assert.equal(request.input, 'a quiet harbour');
});
test('a saved writer keeps its spread and drops an unknown one', () => {
  const data = { nodeType: 'mpw', prompt: '', mpwVariation: { spread: 'subtle' }, outputCollapsed: true };
  assert.deepEqual(api.savedPromptNodeData(data).mpwVariation, { spread: 'subtle' });
  assert.equal(api.savedPromptNodeData({ ...data, mpwVariation: { spread: 'chaos' } }).mpwVariation, undefined);
  assert.equal(api.savedPromptNodeData(data).outputCollapsed, true);
});
