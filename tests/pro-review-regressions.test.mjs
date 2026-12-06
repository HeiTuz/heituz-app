import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { withJobTrackingUi, loadJobTrackingUiRuntime } from './_jobTrackingUiFixture.ts';
import en from '../ui/src/i18n/en.json' with { type: 'json' };

async function until(check) {
  for (let i = 0; i < 60; i++) { if (check()) return; await setImmediate(); }
  assert.fail('Fake request boundary was not reached');
}
function setup(f) {
  const store = f.runtime.useAppStore;
  store.setState({ prompt: 'raw test input', insertedPrompts: [],
    startInFlightPolling() {}, showToast() {}, activeGenerations: 0, inFlight: [], uiMode: 'classic' });
  f.runtime.useMpwStore.setState({ enabled: true, engine: 'codex', models: { codex: 'fake-text', claude: 'fake-claude' } });
  f.route('GET', '/api/mpw/status', () => Response.json({ connected: { codex: true }, models: { codex: ['fake-text'], claude: ['fake-claude'], grok: [] } }));
  return store;
}
const stoppedImage = () => Response.json({ error: { code: 'FAKE_STOP', message: 'No model called' } }, { status: 400 });

for (const found of [true, false]) test(`recovery retains old output until exact new request exists (${found})`, async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    const old = { id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, data: {
      imageUrl: '/generated/old.png', serverNodeId: 'old', status: 'ready', recoveryRequestId: 'new-request' } };
    store.setState({ activeSessionId: 'test-session', graphNodes: [old] });
    f.route('GET', '/api/history', () => Response.json({ items: [
      { sessionId: 'test-session', requestId: found ? 'new-request' : 'old-request', clientNodeId: 'image',
        nodeId: found ? 'new' : 'old', url: found ? '/generated/new.png' : '/generated/old.png', createdAt: 1 },
    ] }));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(f.requests.filter(r => r.url.includes('/api/history')).length, 1);
    const result = store.getState().graphNodes[0].data;
    assert.equal(result.imageUrl, found ? '/generated/new.png' : '/generated/old.png');
    assert.equal(result.serverNodeId, found ? 'new' : 'old');
    assert.equal(result.recoveryRequestId, found ? null : 'new-request');
  });
});

test('classic MPW await cannot revive a generation that completed in the meantime', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f), first = f.defer(), second = f.defer(), mpw = f.defer();
    f.route('POST', '/api/generate', () => f.requests.filter(r => r.method === 'POST' && r.url.endsWith('/api/generate')).length === 1 ? first.promise : second.promise);
    f.route('POST', '/api/mpw/prepare', () => mpw.promise);
    f.runtime.useMpwStore.setState({ enabled: false });
    const a = f.track(store.getState().runGenerate());
    await until(() => f.requests.some(r => r.url.endsWith('/api/generate')));
    f.runtime.useMpwStore.setState({ enabled: true });
    const b = f.track(store.getState().runGenerate());
    await until(() => f.requests.some(r => r.url.endsWith('/api/mpw/prepare')));
    first.resolve(stoppedImage()); await a;
    assert.equal(store.getState().activeGenerations, 0);
    mpw.resolve(Response.json({ finalPrompt: 'Final B' }));
    await until(() => f.requests.filter(r => r.url.endsWith('/api/generate')).length === 2);
    const pending = store.getState();
    second.resolve(stoppedImage()); await b;
    assert.equal(pending.inFlight.length, 1);
    assert.equal(pending.activeGenerations, 1);
    assert.equal(store.getState().inFlight.length, 0);
    assert.equal(store.getState().activeGenerations, 0);
    assert.deepEqual(JSON.parse(f.storage.getItem('imggen2.inFlight') ?? '[]'), []);
  });
});

test('multimode MPW await merges current flights and sequences together', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f), mpw = f.defer(), image = f.defer();
    store.setState({ activeGenerations: 1, inFlight: [{ id: 'completed', prompt: 'A', startedAt: 1 }],
      activeFlightIds: new Set(['completed']), multimodeSequences: { completed: { status: 'pending' } } });
    f.route('POST', '/api/mpw/prepare', () => mpw.promise);
    f.route('POST', '/api/generate/multimode', () => image.promise);
    const work = f.track(store.getState().generateMultimode());
    await until(() => f.requests.some(r => r.url.endsWith('/api/mpw/prepare')));
    store.setState({ activeGenerations: 1, inFlight: [{ id: 'current', prompt: 'C', startedAt: 2 }],
      activeFlightIds: new Set(['current']), multimodeSequences: { current: { status: 'pending' } } });
    mpw.resolve(Response.json({ finalPrompt: 'Final B' }));
    await until(() => f.requests.some(r => r.url.endsWith('/api/generate/multimode')));
    const pending = store.getState(); image.resolve(stoppedImage()); await work;
    assert.ok(pending.inFlight.some(job => job.id === 'current'));
    assert.ok(!pending.inFlight.some(job => job.id === 'completed'));
    assert.ok(pending.activeFlightIds.has('current'));
    assert.ok(!pending.activeFlightIds.has('completed'));
    assert.ok(pending.multimodeSequences.current);
    assert.ok(!pending.multimodeSequences.completed);
    assert.equal(pending.activeGenerations, 2);
  });
});

test('a final remembered without its signature context is written again, not refused for a missing original', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    // Only the final is stored (an older build's leftover, or a cleared context): there is no signature to compare with.
    f.runtime.rememberMpwFinal('Previous final');
    store.setState({ prompt: 'Previous final' });
    f.route('POST', '/api/mpw/prepare', () => Response.json({ finalPrompt: 'New final' }));
    const prepared = await f.runtime.prepareClassicPrompt(store.getState(), store.setState, store.getState);
    const calls = f.requests.filter(r => r.url.endsWith('/api/mpw/prepare'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.input, 'Previous final');
    assert.equal(prepared?.prompt, 'New final');
  });
});

test('the same request reuses its verified final; a changed lane is written again from the original input, never from a final', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f), inputs = [];
    store.setState({ prompt: 'CANARY raw subject' });
    f.route('POST', '/api/mpw/prepare', request => {
      inputs.push(request.body.input);
      return Response.json({ finalPrompt: `Final ${inputs.length}` });
    });
    const prepare = () => f.runtime.prepareClassicPrompt(store.getState(), store.setState, store.getState);
    await prepare(); await prepare();
    assert.equal(inputs.length, 1, 'same signature reuses the verified final without enhancement');
    store.setState({ provider: 'grok' });
    assert.equal((await prepare()).prompt, 'Final 2');
    assert.deepEqual(inputs, ['CANARY raw subject', 'CANARY raw subject'], 'the second writing starts from the original request, not from "Final 1"');
    const persisted = JSON.stringify([...f.storage.values]);
    assert.doesNotMatch(persisted, /CANARY raw subject/);
    assert.match(persisted, /Final 2/);
  });
});

test('after reload unknown raw input cannot silently carry an old enhanced final over to a changed lane', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    store.setState({ prompt: 'CANARY private draft', provider: 'oauth' });
    f.route('POST', '/api/mpw/prepare', () => Response.json({ finalPrompt: 'Saved final' }));
    await f.runtime.prepareClassicPrompt(store.getState(), store.setState, store.getState);
    const fresh = await loadJobTrackingUiRuntime(), reopened = fresh.useAppStore;
    fresh.useMpwStore.setState({ enabled: true, models: { codex: 'fake-text', claude: 'fake-claude' } });
    reopened.setState({ prompt: 'Saved final', provider: 'grok' });
    const requests = f.requests.length;
    assert.equal(await fresh.prepareClassicPrompt(reopened.getState(), reopened.setState, reopened.getState), null);
    assert.equal(f.requests.slice(requests).filter(r => r.method === "POST").length, 0);
    assert.equal(fresh.useMpwStore.getState().error, en.mpw.errors.sourceRequired);
    assert.doesNotMatch(JSON.stringify([...f.storage.values]), /CANARY private draft/);
    reopened.setState({ prompt: 'New editable input' });
    assert.equal((await fresh.prepareClassicPrompt(reopened.getState(), reopened.setState, reopened.getState)).prompt, 'Saved final');
  });
});

test('a final remembered before the built-in presets were removed is still reused after a restart', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    store.setState({ provider: 'oauth' });
    const { provider, imageModel } = store.getState();
    // The signature a build with presets wrote when none was selected: two empty places after the lane.
    const signature = JSON.stringify(['gpt', [], '', 'codex', 'fake-text', provider, imageModel, createHash('sha256').update('[]').digest('hex')]);
    f.runtime.rememberMpwFinal('Final from the older build', { signature });
    const fresh = await loadJobTrackingUiRuntime(), reopened = fresh.useAppStore;
    fresh.useMpwStore.setState({ enabled: true, engine: 'codex', models: { codex: 'fake-text', claude: 'fake-claude' } });
    reopened.setState({ prompt: 'Final from the older build', insertedPrompts: [], provider: 'oauth', imageModel });
    const requests = f.requests.length;
    const prepared = await fresh.prepareClassicPrompt(reopened.getState(), reopened.setState, reopened.getState);
    assert.equal(prepared?.prompt, 'Final from the older build');
    assert.equal(f.requests.slice(requests).filter(r => r.method === 'POST').length, 0, 'nothing is written again');
    assert.equal(fresh.useMpwStore.getState().error, null);
  });
});

for (const workflow of [false, true]) test(`needs-input preserves safe actionable meaning (${workflow ? 'workflow' : 'classic'})`, async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f), toasts = [];
    store.setState({ showToast: message => toasts.push(message), activeSessionId: 'test-session', graphNodes: [
      { id: 'text', type: 'textNode', data: { nodeType: 'text-input', prompt: 'raw input' } },
      { id: 'mpw', type: 'mpwNode', data: { nodeType: 'mpw', mpwEnabled: true } },
      { id: 'image', type: 'imageNode', data: {} },
    ], graphEdges: [
      { id: 'a', source: 'text', target: 'mpw', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' },
      { id: 'b', source: 'mpw', target: 'image', sourceHandle: 'prompt-out', targetHandle: 'prompt-in' },
    ] });
    f.route('POST', '/api/mpw/prepare', () => Response.json({ error: { code: 'MPW_NEEDS_INPUT', message: 'PRIVATE_UPSTREAM_MESSAGE' } }, { status: 400 }));
    const result = workflow
      ? await f.runtime.prepareWorkflowPrompt('image', store.setState, store.getState)
      : await f.runtime.prepareClassicPrompt(store.getState(), store.setState, store.getState);
    assert.equal(result, null);
    const message = workflow ? toasts.join(' ') : f.runtime.useMpwStore.getState().error;
    assert.equal(message, en.mpw.errors.needsInput);
    assert.doesNotMatch(message, /PRIVATE_UPSTREAM_MESSAGE|연결과 기본 모델|텍스트\/MPW 연결/);
    if (workflow) assert.equal(store.getState().graphNodes[1].data.workflowError, en.mpw.errors.needsInput);
    assert.equal(f.requests.filter(r => /\/api\/(generate|node\/generate)$/.test(new URL(r.url).pathname)).length, 0);
  });
});

test('unchanged final prompt is reused without a second MPW call', async () => {
  await withJobTrackingUi(async f => {
    const store = setup(f);
    f.route('POST', '/api/mpw/prepare', () => Response.json({ finalPrompt: 'Verified polished final prompt' }));
    f.route('POST', '/api/generate', stoppedImage);
    await store.getState().runGenerate();
    assert.equal(store.getState().prompt, 'Verified polished final prompt');
    await store.getState().runGenerate();
    assert.equal(f.requests.filter(r => r.url.endsWith('/api/mpw/prepare')).length, 1);
    assert.equal(f.requests.filter(r => r.url.endsWith('/api/generate')).length, 2);
  });
});
