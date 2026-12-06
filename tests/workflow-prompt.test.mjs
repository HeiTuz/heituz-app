import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
const compiled = await build({ stdin: { contents: 'export * from "./ui/src/lib/authModelNodes.ts"; export * from "./ui/src/lib/workflowPrompt.ts"; export * from "./ui/src/lib/nodeConnectionValidation.ts"; export * from "./ui/src/lib/nodeGraph.ts"; export * from "./lib/nodeTemplateFile.ts";', resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
const api = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
stop();
function fixture() {
  return { nodes: [
    { id: 'text', type: 'textNode', position: { x: 0, y: 0 }, data: { nodeType: 'text-input', prompt: 'Editable raw input' } },
    { id: 'mpw', type: 'mpwNode', position: { x: 300, y: 0 }, data: { nodeType: 'mpw', prompt: '', mpwEnabled: true } },
    { id: 'gen', type: 'imageNode', position: { x: 600, y: 0 }, data: { prompt: 'Unused local fallback', model: 'fake-image-model' } },
  ], edges: [
    { id: 'a', source: 'text', target: 'mpw', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' },
    { id: 'b', source: 'mpw', target: 'gen', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' },
  ] };
}
const defaults = { engine: 'codex', model: 'fake-default', models: { codex: 'fake-default', claude: 'fake-claude' } };
test('enhancer final text alone reaches fake generation; node settings override app defaults', async () => {
  const graph = fixture(), requests = [], generated = [];
  graph.nodes[1].data.mpwEngine = 'claude'; graph.nodes[1].data.mpwModel = 'fake-override';
  const prompt = await api.resolveWorkflowPrompt(graph.nodes, graph.edges, 'gen', { defaults, signal: new AbortController().signal, enhance: async request => { requests.push(request); return { finalPrompt: 'Final only', internalInstructions: 'DO NOT SAVE' }; } });
  generated.push({ prompt, model: graph.nodes[2].data.model });
  assert.equal(requests[0].input, 'Editable raw input'); assert.equal(requests[0].engine, 'claude'); assert.equal(requests[0].model, 'fake-override');
  assert.deepEqual(generated, [{ prompt: 'Final only', model: 'fake-image-model' }]); assert.equal(graph.nodes[0].data.prompt, 'Editable raw input');
});
test('bypass passes input unchanged and never calls enhancer', async () => {
  const graph = fixture(); graph.nodes[1].data.mpwEnabled = false;
  assert.equal(await api.resolveWorkflowPrompt(graph.nodes, graph.edges, 'gen', { defaults, signal: new AbortController().signal, enhance: () => { throw new Error('Unexpected'); } }), 'Editable raw input');
});
test('failure, invalid final and canceled enhancement stop downstream generation', async () => {
  for (const mode of ['failure', 'invalid', 'cancel']) {
    const graph = fixture(), controller = new AbortController(); let generated = false;
    await assert.rejects(async () => {
      const prompt = await api.resolveWorkflowPrompt(graph.nodes, graph.edges, 'gen', { defaults, signal: controller.signal, enhance: async () => { if (mode === 'failure') throw new Error('fake'); if (mode === 'cancel') controller.abort(); return { finalPrompt: mode === 'invalid' ? '' : 'Final' }; } });
      generated = Boolean(prompt);
    }); assert.equal(generated, false);
  }
});
test('prompt port validation rejects wrong type, second input and cycle without changing image refs', () => {
  const graph = fixture(); assert.equal(api.isValidFlowConnection(graph.edges[0], graph.nodes, []), true);
  assert.equal(api.isValidFlowConnection({ source: 'gen', target: 'mpw', sourceHandle: 'source-right', targetHandle: 'prompt-in' }, graph.nodes, []), false);
  assert.equal(api.isValidFlowConnection(graph.edges[0], graph.nodes, graph.edges), false);
  assert.equal(api.isValidFlowConnection({ source: 'mpw', target: 'mpw', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' }, graph.nodes, []), false);
  assert.deepEqual(api.getImageParentEdges(graph.nodes, graph.edges), []);
});
test('workflow input and settings survive portable save/reopen and remain replaceable; runtime/internal fields do not', () => {
  const graph = fixture(); graph.nodes[1].data.mpwEngine = 'claude'; graph.nodes[1].data.mpwModel = 'fake-override';
  graph.nodes[1].data.internalInstructions = 'DO NOT SAVE'; graph.nodes[1].data.workflowOutput = 'Runtime only';
  const template = api.buildTemplateFile({ id: 'fixture', name: 'Fixture', description: '', source: 'user', graph, tags: [], version: 1, createdAt: 1, updatedAt: 1 });
  const serialized = JSON.stringify(template); assert.ok(serialized.includes('Editable raw input')); assert.ok(!serialized.includes('DO NOT SAVE')); assert.ok(!serialized.includes('Runtime only'));
  const saved = api.savedPromptNodeData(graph.nodes[1].data); assert.equal(saved.mpwModel, 'fake-override'); assert.equal(saved.internalInstructions, undefined); assert.equal(saved.workflowOutput, undefined);
  const restored = JSON.parse(serialized).graph.nodes; assert.equal(restored[0].type, 'textNode'); assert.equal(restored[1].type, 'mpwNode');
  restored[0].data.prompt = 'New run input'; assert.equal(restored[0].data.prompt, 'New run input'); assert.equal(graph.nodes[0].data.prompt, 'Editable raw input');
});


for (const engine of ['codex', 'claude', 'grok']) test(`a saved account model node ${engine} survives save/reopen and cannot silently bypass auth processing`, async () => {
  // The palette no longer makes account model nodes (one MPW node picks the account inside); graphs saved with one still open and run.
  assert.equal(api.promptCommandData(`auth-${engine}`), null);
  const graph = fixture();
  graph.nodes[1].data = { prompt: '', nodeType: 'mpw', mpwEngine: engine, authModelNode: true, mpwEnabled: true, mpwModel: 'chosen-model' };
  assert.equal(graph.nodes[1].data.authModelNode, true);
  const saved = api.buildTemplateFile({ id: 'account-node', name: '계정 모델 노드', description: '', source: 'user', graph, tags: [], version: 1, createdAt: 1, updatedAt: 1 });
  const restored = JSON.parse(JSON.stringify(saved)).graph;
  assert.equal(restored.nodes[1].data.mpwEngine, engine);
  assert.equal(restored.nodes[1].data.authModelNode, true);
  restored.nodes[1].data.mpwEnabled = false;
  let calls = 0;
  await assert.rejects(api.resolveWorkflowPrompt(restored.nodes, restored.edges, 'gen', { defaults, signal: new AbortController().signal, enhance: async request => {
    calls++; assert.equal(request.engine, engine); assert.equal(request.model, 'chosen-model'); throw Object.assign(new Error('로그인 필요'), { code: 'MPW_DISCONNECTED' });
  } }));
  assert.equal(calls, 1);
});

test('long editable source is preserved; only enhanced output has the final length limit',async()=>{
 const graph=fixture(),input='A detailed image request. '.repeat(200).trim();graph.nodes[0].data.prompt=input;
 let received;
 const deps={defaults,signal:new AbortController().signal,enhance:async request=>{received=request.input;return {finalPrompt:'A concise final image prompt.'};}};
 assert.equal(await api.resolveWorkflowPrompt(graph.nodes,graph.edges,'gen',deps),'A concise final image prompt.');assert.equal(received,input);
 graph.nodes[1].data.mpwEnabled=false;
 assert.equal(await api.resolveWorkflowPrompt(graph.nodes,graph.edges,'gen',{...deps,enhance:()=>assert.fail('must not enhance')}),input);
 assert.equal(graph.nodes[0].data.prompt,input);
});
