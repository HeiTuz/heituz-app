import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * MPW on with no usable account stops every way of sending a template run (D1), "generate anew" included: the question about
 * the earlier billing is not asked, no plan is requested and nothing is sent, and the toast says what to do. The usual
 * account-connected press still goes on.
 */
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'oauth', model: 'gpt-6-luna', billing: 'subscription'};
const planOf = (requestId) => ({requestId, mode: 'upstream', planHash: 'plan-mpw-1', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1}, spend: 1, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [{stepId: 'stp_image', ordinal: 0, nodeType: 'image.generate', nodeId: 'image', requestId, attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: []}],
  provenance: {workflowHash: 'wf-mpw', template: {id: 'basic-image', version: 1}, bindings: {}}});
const attempt = (over = {}) => ({attemptId: 'att_mpw', number: 1, state: 'unknown', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: 'settled', reasonCode: 'NETWORK_FAILED', reason: null, reconcilable: true, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: null, ...over});
const IMAGE = 'data:image/png;base64,cGljdHVyZQ==';
const MPW = {mpwEnabled: true, mpwEngine: 'codex', mpwModel: 'gpt-6-luna'};
const heldRun = (bindings) => ({schema: 'imggen2.run/1', runId: 'run_form_mpw', requestId: 'form_mpw', sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state: 'unknown', createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-mpw-1',
  provenance: {workflowHash: 'wf-mpw', template: {id: 'basic-image', version: 1}, bindings}, summary: null, unchanged: [], spendCap: null,
  steps: [{stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId: 'form_mpw', disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state: 'unknown', inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt()]}]});
const accounts = (codex) => ({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex, claude: false, grok: false}, statusKnown: true});
const posts = (f) => f.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/runs');

async function setup(f, bindings, connected) {
  const store = f.runtime.useAppStore, toasts = [];
  globalThis.window.history = {replaceState() {}};
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  store.setState({locale: 'en', uiMode: 'classic', prompt: '', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null, quality: 'low', format: 'png', moderation: 'low',
    reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false, providerUrlReference: null, referenceImages: [], trayItems: [], selectedElementIds: [],
    videoModelSelected: false, activeGenerations: 0, inFlight: [], getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {},
    async addGeneratedHistoryItem() {}, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard() {}});
  f.runtime.useMpwStore.setState(accounts(connected));
  f.route('GET', '/api/runs', () => Response.json({runs: [heldRun(bindings)]}));
  f.route('POST', '/api/runs', (request) => (request.body.dryRun ? Response.json(planOf(request.body.requestId)) : Response.json(planOf(request.body.requestId), {status: 202})));
  await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
  assert.deepEqual(f.runtime.useFormRunStore.getState().templateHolds.map((entry) => entry.hold.attemptId), ['att_mpw']);
  return {store, toasts};
}
async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id); }
  await work;
}
const NEEDS_CONNECT = 'Prompt polishing runs on your connected account · Connect account';

test('"generate anew" over a run that had MPW on, with no usable account, asks nothing and plans nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = await setup(f, {prompt: 'a harbour', provider: 'oauth', model: 'gpt-6-luna', ...MPW}, false);
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_mpw', store.setState, store.getState, async (model) => { asked.push(model); return true; }));
    assert.deepEqual(asked, [], 'the billing question is not put to the user for a send that cannot go');
    assert.equal(posts(f).length, 0, 'no plan request, no send');
    assert.deepEqual(toasts.at(-1), {message: NEEDS_CONNECT, error: true});
  });
});

test('the same "generate anew" with the account connected asks, plans and sends', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = await setup(f, {prompt: 'a harbour', provider: 'oauth', model: 'gpt-6-luna', ...MPW}, true);
    const asked = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_mpw', store.setState, store.getState, async (model) => { asked.push(model); return true; })));
    assert.equal(asked.length, 1);
    assert.deepEqual(posts(f).map((r) => Boolean(r.body.dryRun)), [true, false], 'the plan, then the send naming the attempt');
    assert.equal(posts(f)[1].body.supersedesAttemptId, 'att_mpw');
  });
});

test('a run that had MPW off is not stopped by the account state of a switch it never used', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = await setup(f, {prompt: 'a harbour', provider: 'oauth', model: 'gpt-6-luna', mpwEnabled: false}, false);
    const asked = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_mpw', store.setState, store.getState, async (model) => { asked.push(model); return true; })));
    assert.equal(asked.length, 1);
    assert.equal(posts(f).filter((r) => !r.body.dryRun).length, 1);
  });
});

test('the send itself is stopped too: the account lost between the question and the send sends nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = await setup(f, {prompt: 'a harbour', provider: 'oauth', model: 'gpt-6-luna', ...MPW}, true);
    await f.track(f.runtime.generateTemplateAnewImpl('att_mpw', store.setState, store.getState, async () => {
      f.runtime.useMpwStore.setState({connected: {codex: false, claude: false, grok: false}});
      return true;
    }));
    assert.equal(posts(f).length, 0, 'the account was disconnected while the question was open');
    assert.deepEqual(toasts.at(-1), {message: NEEDS_CONNECT, error: true});
  });
});

test('re-attaching images does not plan with MPW on and no usable account: the form\'s judgement request is not sent', async () => {
  await withJobTrackingUi(async (f) => {
    const recorded = {prompt: 'with a picture', provider: 'oauth', model: 'gpt-6-luna', references: [{sha256: 'a'.repeat(64), bytes: 9}], ...MPW};
    const {store, toasts} = await setup(f, recorded, false);
    store.setState({prompt: 'with a picture'});
    store.getState().addReferenceDataUrl(IMAGE);
    assert.equal(store.getState().referenceImages.length, 1);
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_mpw', store.setState, store.getState, async (model) => { asked.push(model); return true; }));
    assert.deepEqual(asked, []);
    assert.equal(posts(f).length, 0, 'not even the plan request that tells whether the form holds the same request');
    assert.deepEqual(toasts.at(-1), {message: NEEDS_CONNECT, error: true});
  });
});
