import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * The form's plan with a signed-out account (U3a on the template path): the dialog is shown blocked even where the form would
 * skip it, and a 422 ACCOUNT_OFFLINE at the send shows the same plan blocked again. Nothing is followed and no error toast is left.
 * The real store runs against a fake server; nothing reaches a provider.
 */
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'grok', model: 'grok-imagine-image', billing: 'subscription'};
const planOf = (requestId, accounts) => ({requestId, mode: 'upstream', planHash: 'plan-form-offline', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1}, spend: 1, unavailableSteps: 0}},
  unchanged: [], spendCap: null, accounts,
  steps: [{stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId, attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: []}],
  provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {}}});
const offline = {error: {code: 'ACCOUNT_OFFLINE', message: 'An account used by this run requires login', details: {accounts: [{account: 'grok', ready: false, reason: 'login_required'}]}}};

function setup(f) {
  const store = f.runtime.useAppStore, toasts = [];
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null});
  store.setState({locale: 'en', uiMode: 'classic', prompt: 'a harbour at dusk', insertedPrompts: [], provider: 'grok', imageModel: 'grok-imagine-image', imageToolModel: null,
    quality: 'high', format: 'png', moderation: 'low', reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false,
    providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {}, async runGenerate() {}, async addGeneratedHistoryItem() {},
    showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard(code) { toasts.push({card: code}); }});
  return {store, toasts};
}

/** The fake /api/runs: the dry run reports `planAccounts`, every send is refused as offline. */
function serve(f, planAccounts) {
  const sent = [];
  f.route('POST', '/api/runs', (request) => {
    if (request.body.dryRun) return Response.json(planOf(request.body.requestId, planAccounts));
    sent.push(request.body);
    return Response.json(offline, {status: 422});
  });
  return sent;
}
// The real dialog cannot be confirmed while blocked; this one says yes to anything else, so a skipped block would send.
const answer = (asked) => async (model) => { asked.push(model); return model.blocked ? null : {spendCap: null, dontAsk: false}; };

for (const expiresAtSubmit of [false, true]) {
  test(`form run ${expiresAtSubmit ? 'shows the plan blocked again after a 422 at the send' : 'does not send a plan with a signed-out account'}`, async () => {
    await withJobTrackingUi(async (f) => {
      const {store, toasts} = setup(f);
      const sent = serve(f, [{account: 'grok', ready: expiresAtSubmit}]);
      const asked = [];
      await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, answer(asked)));
      assert.equal(sent.length, expiresAtSubmit ? 1 : 0);
      assert.equal(asked.length, expiresAtSubmit ? 2 : 1);
      assert.equal(asked.at(-1).blocked, 'accountOffline');
      assert.deepEqual(asked.at(-1).offlineAccounts, ['grok']);
      assert.equal(asked.at(-1).allowDontAsk, false);
      assert.deepEqual(toasts, []);
      assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
    });
  });
}

test('"do not ask again" does not skip a plan whose account signed out', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    const sent = [];
    // The first press is answered with "do not ask again" and refused at the send; the second plan is offline.
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId, [{account: 'grok', ready: sent.length === 0}]));
      sent.push(request.body);
      return Response.json(offline, {status: 422});
    });
    const asked = [];
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async (model) => { asked.push(model); return model.blocked ? null : {spendCap: null, dontAsk: true}; }));
    assert.equal(asked[0].allowDontAsk, true);
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, answer(asked)));
    assert.equal(sent.length, 1);
    assert.equal(asked.at(-1).blocked, 'accountOffline');
  });
});

test('"generate anew" shows the plan it would skip when an account signed out, and sends nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const attempt = {attemptId: 'att_old', number: 1, state: 'unknown', supersedes: null, provider: 'grok', model: 'grok-imagine-image', stage: 'settled', reasonCode: 'NETWORK_FAILED', reason: null,
      reconcilable: true, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: null};
    const held = {schema: 'imggen2.run/1', runId: 'run_form_old', requestId: 'form_old', sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state: 'unknown',
      createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-form-offline', provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour at dusk', provider: 'grok'}},
      summary: null, unchanged: [], spendCap: null,
      steps: [{stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId: 'form_old', disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state: 'unknown',
        inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt]}]};
    f.route('GET', '/api/runs', () => Response.json({runs: [held]}));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const sent = serve(f, [{account: 'grok', ready: false, reason: 'login_required'}]);
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_old', store.setState, store.getState, async () => true, answer(asked)));
    assert.equal(sent.length, 0);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].blocked, 'accountOffline');
    assert.deepEqual(toasts.filter((toast) => toast.error), []);
  });
});
