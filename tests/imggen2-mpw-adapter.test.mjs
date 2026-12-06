import test from 'node:test';
import assert from 'node:assert/strict';
import { createImggen2MpwService, extractImggen2FinalPrompt, imggen2MpwConnected, imggen2MpwDefaultModel } from '../lib/mpw/imggen2-enhancer.js';
import { requestPromptBuilderChat } from '../lib/promptBuilder/client.js';
import { registerMpwRoutes } from '../routes/mpw.js';

const response = JSON.stringify({ status: 'ready', finalPrompt: 'A blue ceramic mug on a white background.' });
const context = () => ({ oauthReadyState: 'ready', oauthTransport: 'proxy', config: { promptBuilder: { backend: 'oauth', model: 'gpt-6-sol' } } });

test('native adapter reuses Prompt Builder with explicit OAuth, chosen model, and final-only result', async () => {
  const ctx = context();
  let calls = 0;
  const service = createImggen2MpwService(ctx, async (runtime, input, lanes, signal, policy) => {
    calls++;
    assert.equal(runtime, ctx);
    assert.equal(input.backend, 'oauth');
    assert.equal(input.model, 'gpt-6-astra');
    assert.ok(input.messages[0].content.includes('CANARY raw input'));
    assert.equal(lanes.oauth.status, 'ready');
    assert.ok(signal instanceof AbortSignal);
    assert.equal(policy.systemPrompt, 'SYNTHETIC MPW SERVER POLICY');
    return { message: { content: response } };
  }, async () => 'SYNTHETIC MPW SERVER POLICY');
  const final = await service.prepare('CANARY raw input', true, { engine: 'codex', model: 'gpt-6-astra' }, new AbortController().signal);
  assert.equal(final, 'A blue ceramic mug on a white background.');
  assert.ok(!final.includes('CANARY'));
  assert.equal(calls, 1);
  await assert.rejects(service.prepare('input', true, { engine: 'claude', model: 'fake' }), { code: 'MPW_DISCONNECTED' });
});

test('native defaults inherit OAuth settings and readiness follows original runtime', () => {
  const ctx = context();
  assert.equal(imggen2MpwDefaultModel(ctx), 'gpt-6-sol');
  assert.deepEqual(imggen2MpwConnected(ctx), { codex: true, claude: false, grok: false });
  ctx.oauthReadyState = 'failed';
  ctx.config.promptBuilder.backend = 'api';
  assert.equal(imggen2MpwDefaultModel(ctx), 'gpt-6.2-sol');
  assert.deepEqual(imggen2MpwConnected(ctx), { codex: false, claude: false, grok: false });
});

test('malformed or empty final sections fail closed', () => {
  for (const value of ['CANARY raw response', JSON.stringify({ status: 'ready', finalPrompt: '' }), JSON.stringify({ status: 'ready', finalPrompt: 'final', internalInstructions: 'CANARY' })]) {
    assert.throws(() => extractImggen2FinalPrompt(value), { code: 'MPW_INVALID_FINAL' });
  }
  assert.throws(() => extractImggen2FinalPrompt('{"status":"needs-input"}'), { code: 'MPW_NEEDS_INPUT' });
});

test('normal route advertises native defaults without network calls or CLI launch', async () => {
  const saved = process.env.IMGGEN2_OFFLINE_PREVIEW;
  const savedCli = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  process.env.IMGGEN2_MPW_CLAUDE_CLI = '/tmp/missing-claude-fixture';
  delete process.env.IMGGEN2_OFFLINE_PREVIEW;
  try {
    const gets = new Map();
    registerMpwRoutes({ get(path, handler) { gets.set(path, handler); }, post() {} }, context());
    let body;
    await gets.get('/api/mpw/status')({}, { json(value) { body = value; } });
    assert.deepEqual(body.connected, { codex: true, claude: false, grok: false });
    assert.equal(body.defaults.codex, 'gpt-6-sol');
    assert.equal(body.offline, false);
  } finally {
    if (savedCli === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI;
    else process.env.IMGGEN2_MPW_CLAUDE_CLI = savedCli;
    if (saved === undefined) delete process.env.IMGGEN2_OFFLINE_PREVIEW;
    else process.env.IMGGEN2_OFFLINE_PREVIEW = saved;
  }
});

test('caller cancellation aborts original text HTTP transport (fake fetch only)', async () => {
  const saved = globalThis.fetch;
  const controller = new AbortController();
  let signal;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  globalThis.fetch = async (_url, init) => {
    signal = init.signal;
    started();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')), { once: true }));
  };
  try {
    const result = requestPromptBuilderChat(context(), { backend: 'oauth', model: 'gpt-6-sol', messages: [{ role: 'user', content: 'fake' }] }, { oauth: { status: 'ready' } }, controller.signal);
    await ready;
    controller.abort();
    await assert.rejects(result);
    assert.equal(signal.aborted, true);
  } finally { globalThis.fetch = saved; }
});
