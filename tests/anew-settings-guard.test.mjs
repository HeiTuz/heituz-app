import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * "Generate anew" shows what it will send, and pressing it again is not a second request (P5b S10, from the S1 residue). The
 * classic path remembers the body of the request this window made; the dialog lists its settings, and an attempt can be under
 * decision once at a time: while the question is open or the request it started is going out, another press opens no second
 * question and sends nothing.
 */
const hold = (over = {}) => ({runId: 'run_1', requestId: 'req-1', attemptId: 'att_1', state: 'unknown', stage: 'settled', reconcilable: false, reasonCode: 'NETWORK_FAILED', reason: null, surface: 'generate', intentKey: 'gi-aaaa', sessionId: null, prompt: 'a harbour at dawn', provider: 'oauth', model: 'gpt-6-luna', createdAt: 1, ...over});
const payload = {prompt: 'a harbour at dawn', provider: 'oauth', model: 'gpt-6-luna', size: '1536x1024', quality: 'high', n: 1, references: ['AAAA', 'BBBB']};

test('the question lists the settings of the request it will send again, with the images only counted', async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({locale: 'en', classicHolds: [hold()], showToast() {}});
    f.runtime.rememberClassicRequest('req-1', {kind: 'generate', payload});
    f.runtime.bindClassicIntent('req-1', 'gi-aaaa');
    const asked = [];
    store.setState({runClassicAnew: async () => {}});
    await store.getState().generateClassicAnew('att_1', async (model) => { asked.push(model); return false; });
    assert.deepEqual(asked[0].settings, [
      {label: 'Prompt', value: 'a harbour at dawn'}, {label: 'Route', value: 'oauth'}, {label: 'Model', value: 'gpt-6-luna'},
      {label: 'Size', value: '1536x1024'}, {label: 'Quality', value: 'High'}, {label: 'References', value: '2 image(s)'}]);
    assert.doesNotMatch(JSON.stringify(asked[0]), /AAAA|BBBB/, 'image bytes are not part of the question');
  });
});

test('pressing "generate anew" again while the question is open or the request is going out opens no second question and sends once', async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore, toasts = [];
    store.setState({locale: 'en', classicHolds: [hold()], showToast(message, error) { toasts.push({message, error: Boolean(error)}); }});
    f.runtime.rememberClassicRequest('req-1', {kind: 'generate', payload});
    f.runtime.bindClassicIntent('req-1', 'gi-aaaa');
    const sent = [], gateSend = f.defer();
    store.setState({runClassicAnew: async (kind, body, ids) => { sent.push(ids); await gateSend.promise; }});
    const gateAsk = f.defer(), dialogs = [];
    const first = f.track(store.getState().generateClassicAnew('att_1', async (model) => { dialogs.push(model); await gateAsk.promise; return true; }));
    for (let i = 0; i < 10; i++) await setImmediate();
    await f.track(store.getState().generateClassicAnew('att_1', async (model) => { dialogs.push(model); return true; }));
    assert.equal(dialogs.length, 1, 'no second question while the first is open');
    assert.deepEqual(toasts.at(-1), {message: 'The same request is already running', error: true});
    gateAsk.resolve(undefined);
    for (let i = 0; i < 10; i++) await setImmediate();
    assert.equal(sent.length, 1, 'the request went out');
    // The hold list has not been read again yet: the same press still opens nothing and sends nothing.
    await f.track(store.getState().generateClassicAnew('att_1', async (model) => { dialogs.push(model); return true; }));
    assert.equal(dialogs.length, 1);
    assert.equal(sent.length, 1);
    gateSend.resolve(undefined);
    await first;
    // When the call is over the attempt can be decided again (the hold list says whether it still needs it).
    await f.track(store.getState().generateClassicAnew('att_1', async (model) => { dialogs.push(model); return false; }));
    assert.equal(dialogs.length, 2);
  });
});

test('a sibling row of the same intent opens no second question and sends nothing while the first anew is going out', async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore, toasts = [];
    // Two attempts of one intent: one anew replaces both, so a second press from the other row must not send a second request.
    store.setState({locale: 'en', classicHolds: [hold(), hold({attemptId: 'att_2'}), hold({attemptId: 'att_3', intentKey: 'gi-bbbb', requestId: 'req-3'})],
      showToast(message, error) { toasts.push({message, error: Boolean(error)}); }});
    f.runtime.rememberClassicRequest('req-1', {kind: 'generate', payload});
    f.runtime.bindClassicIntent('req-1', 'gi-aaaa');
    f.runtime.rememberClassicRequest('req-3', {kind: 'generate', payload});
    f.runtime.bindClassicIntent('req-3', 'gi-bbbb');
    const sent = [], gateSend = f.defer(), dialogs = [];
    store.setState({runClassicAnew: async (kind, body, ids) => { sent.push(ids); await gateSend.promise; }});
    const first = f.track(store.getState().generateClassicAnew('att_1', async (model) => { dialogs.push(model); return true; }));
    for (let i = 0; i < 10; i++) await setImmediate();
    assert.equal(sent.length, 1);
    const second = f.track(store.getState().generateClassicAnew('att_2', async (model) => { dialogs.push(model); return true; }));
    for (let i = 0; i < 10; i++) await setImmediate();
    const seen = {dialogs: dialogs.length, sent: sent.length, toast: toasts.at(-1)};
    // Another intent is its own decision and is not blocked.
    const other = f.track(store.getState().generateClassicAnew('att_3', async (model) => { dialogs.push(model); return false; }));
    for (let i = 0; i < 10; i++) await setImmediate();
    const otherDialogs = dialogs.length;
    gateSend.resolve(undefined);
    await Promise.all([first, second, other]);
    assert.equal(seen.dialogs, 1, 'the sibling row opens no question');
    assert.equal(seen.sent, 1, 'and sends nothing');
    assert.deepEqual(seen.toast, {message: 'The same request is already running', error: true});
    assert.equal(otherDialogs, 2);
  });
});
