import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const out = join(root, 'output/live-check/workflow-eight-20261015'), statePath = join(out, 'prepared.json');
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:34590').origin;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) throw Error('LOOPBACK_REQUIRED');
let state;
try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; state = { origin }; }
if (state.origin !== origin) throw Error('PREPARATION_SERVER_MISMATCH');
await mkdir(out, { recursive: true });
const save = () => writeFile(statePath, JSON.stringify(state, null, 2));

async function request(path, init = {}) {
  const response = await fetch(origin + path, { ...init, signal: AbortSignal.timeout(30000) });
  const body = await response.json();
  if (!response.ok) throw Error(`${path} ${response.status} ${JSON.stringify(body)}`);
  return body;
}
const post = (path, body) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function storeSession(key, title, graph) {
  if (!state[key]) { state[key] = (await post('/api/sessions', { title })).session.id; await save(); }
  const { session } = await request(`/api/sessions/${state[key]}`);
  if (!state[`${key}Saved`]) {
    if (session.graphVersion !== 0 || session.nodes.length) throw Error('PREPARATION_GRAPH_ALREADY_CHANGED');
    await request(`/api/sessions/${state[key]}/graph`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': String(session.graphVersion) }, body: JSON.stringify(graph) });
    state[`${key}Saved`] = true; await save();
  }
  const readback = (await request(`/api/sessions/${state[key]}`)).session;
  if (readback.nodes.length !== 5 || readback.edges.length !== 5 || readback.nodes.find(node => node.id === 'grok')?.data?.n !== 8) throw Error('PREPARATION_READBACK_FAILED');
  return readback;
}

const health = await request('/api/health');
if (health.app !== 'imggen2' || !health.liveCheck || health.probe || resolve(health.root) !== resolve(root)) throw Error('DEDICATED_NORMAL_LIVE_SERVER_REQUIRED');
const graph = JSON.parse(await readFile(new URL('./workflow-eight-graph.json', import.meta.url), 'utf8'));
if (!state.templateId) {
  const template = { name: '이미지 · MPW · Grok 변형 · 저장', description: '이미지와 프롬프트를 입력하고 장수를 선택해 변형을 만든 뒤 ZIP으로 저장합니다. 기본 8장.', tags: ['grok', 'workflow-eight-20261015'],
    graph: { nodes: graph.nodes.map(({ x, y, ...node }) => ({ ...node, position: { x, y } })), edges: graph.edges.map(edge => ({ ...edge, sourceHandle: edge.data.sourceHandle, targetHandle: edge.data.targetHandle })) } };
  state.templateId = (await post('/api/node-templates', template)).template.id; await save();
}
await storeSession('workflowSessionId', '이미지 · MPW · Grok 8개 · 저장', graph);
if (!state.sourceFilename) {
  const bytes = await readFile(join(root, 'output/live-check/matrix-20261014/fixtures/photo-src.jpg'));
  const imported = await request('/api/history/import-local', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-Imggen2-Original-Filename': 'workflow-fixture.jpg' }, body: bytes });
  state.sourceFilename = imported.item.filename; await save();
}
if (!state.elementId) {
  const name = '워크플로 검증용 파란 머그와 사과';
  state.elementId = (await post('/api/assets', { kind: 'element', name, filePath: state.sourceFilename, metadata: { elementKind: 'scene', name, refs: [state.sourceFilename] } })).asset.id;
  await save();
}
const testGraph = structuredClone(graph), ref = testGraph.nodes.find(node => node.id === 'ref');
Object.assign(ref.data, { elementId: state.elementId, elementName: '파란 머그와 빨간 사과', refCount: 1, missing: false, thumbnailUrl: `/generated/${state.sourceFilename}` });
testGraph.nodes.find(node => node.id === 'text').data.prompt = '참조 이미지의 파란 머그와 빨간 사과를 유지한 정물 사진을 만들어 주세요. 머그와 사과의 색과 형태는 유지하고 카메라 구도와 자연광을 조금씩 달리한 변형을 원합니다. 밝고 단정한 탁자와 배경, 자연스러운 그림자. 문자와 로고는 넣지 마세요.';
const testSession = await storeSession('testSessionId', 'Grok 8개 변형 · 승인된 검증', testGraph);
state.testGraphVersion = testSession.graphVersion;
await save();
console.log(JSON.stringify({ ...state, generationPosts: 0 }));
