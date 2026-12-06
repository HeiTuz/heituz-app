import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * "Generate anew" over a form request that carried uploaded images (P5b S10). The ledger keeps such an image as a digest, so the
 * request cannot be sent again from its record: the user is asked, the form is opened with the request's values, and once the
 * images are attached again the same press asks the usual question over exactly that one attempt. In between, the form's plain
 * "generate" gets nowhere: the same workflow content is still the request in doubt (I1).
 */
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'oauth', model: 'gpt-6-luna', billing: 'subscription'};
const planStep = (over) => ({stepId: `stp_${over.nodeId}`, ordinal: 0, nodeType: 'image.generate', attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: [], ...over});
const planOf = (requestId, workflowHash) => ({requestId, mode: 'upstream', planHash: 'plan-up-1', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1}, spend: 1, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [planStep({nodeId: 'image', requestId})], provenance: {workflowHash, template: {id: 'basic-image', version: 1}, bindings: {}}});
const attempt = (over = {}) => ({attemptId: 'att_x', number: 1, state: 'succeeded', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: 5000, ...over});
const stepView = (requestId, state, over = {}) => ({stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId, disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [], ...over});
const BINDINGS = {prompt: 'with a picture', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high', references: [{sha256: 'a'.repeat(64), bytes: 9}]};
const runView = (requestId, state, steps, over = {}) => ({schema: 'imggen2.run/1', runId: `run_${requestId}`, requestId, sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state, createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-up-1',
  provenance: {workflowHash: 'wf-up', template: {id: 'basic-image', version: 1}, bindings: BINDINGS}, summary: null, unchanged: [], spendCap: null, steps, ...over});
const held = () => runView('form_up', 'unknown', [stepView('form_up', 'unknown', {attempts: [attempt({attemptId: 'att_up', state: 'unknown', stage: 'settled', reasonCode: 'NETWORK_FAILED', reconcilable: true, finishedAt: null})]})]);
const done = (id) => runView(id, 'succeeded', [stepView(id, 'succeeded', {attempts: [attempt({supersedes: 'att_up', result: {nodeId: 'n_1', filename: 'picture.png', sha256: 's', bytes: 3}})]})], {provenance: {workflowHash: 'wf-up', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'with a picture'}}});
const IMAGE = 'data:image/png;base64,cGljdHVyZQ==';
const runsPosts = (f) => f.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/runs');
async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id); }
  await work;
}

/** The wish the server holds: the recorded values with the image attached again. Any other prompt or image is another wish. */
const heldWish = (body) => body.template.bindings.prompt === 'with a picture' && body.template.bindings.references?.[0] === IMAGE;
const uncertain = () => Response.json({error: {code: 'RUN_STEP_UNCERTAIN', message: 'held', details: {runId: 'run_form_up', requestId: 'form_up', attemptId: 'att_up', state: 'unknown', stage: 'settled', reconcilable: true}}}, {status: 409});

async function setup(f, dryRunFails = {value: null}) {
  const store = f.runtime.useAppStore, toasts = [];
  globalThis.window.history = {replaceState() {}};
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  store.setState({locale: 'en', uiMode: 'home', prompt: '', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null, quality: 'low', format: 'png', moderation: 'low',
    reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false, providerUrlReference: null, referenceImages: [], trayItems: [], selectedElementIds: [],
    videoModelSelected: false, activeGenerations: 0, inFlight: [], getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {},
    async addGeneratedHistoryItem() {}, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard() {}});
  const sent = [];
  f.route('GET', '/api/runs', (request) => {
    const id = new URL(request.url).searchParams.get('requestId');
    return Response.json({runs: id ? [done(id)] : [held()]});
  });
  f.route('POST', '/api/runs', (request) => {
    // As the real server answers (tests/run-reattach-hold.test.ts): the plan request of the held wish is refused, any other is planned.
    // The plan request that names the attempt (the explicit "generate anew") is not held by it, as in routes/runs.ts.
    if (request.body.dryRun && request.body.supersedesAttemptId) return Response.json(planOf(request.body.requestId, 'wf-up'));
    if (request.body.dryRun) return dryRunFails.value ?? (heldWish(request.body) ? uncertain() : Response.json(planOf(request.body.requestId, 'wf-up')));
    sent.push(request.body);
    return request.body.supersedesAttemptId ? Response.json(planOf(request.body.requestId, 'wf-up'), {status: 202}) : uncertain();
  });
  await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
  assert.deepEqual(f.runtime.useFormRunStore.getState().templateHolds.map((entry) => entry.hold.attemptId), ['att_up']);
  return {store, toasts, sent};
}

test('the first press asks about the images and, on yes, opens the form with the request\'s values and no images; nothing is sent', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, sent} = await setup(f);
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return false; }));
    assert.deepEqual(asked.map((model) => [model.variant, model.kind, model.count, model.prompt]), [['notice', 'reattach', 1, 'with a picture']]);
    assert.ok(asked[0].settings.some((row) => row.label === 'Prompt' && row.value === 'with a picture'), 'the question lists the values that will be put in the form');
    assert.equal(store.getState().prompt, '', 'declined: the form is as it was');
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async () => true));
    assert.equal(store.getState().prompt, 'with a picture');
    assert.equal(store.getState().quality, 'high');
    assert.deepEqual(store.getState().referenceImages, [], 'the images are not invented: the user attaches them again');
    assert.equal(store.getState().uiMode, 'classic');
    assert.match(toasts.at(-1).message, /Attach the 1 reference image\(s\) again/);
    assert.equal(sent.length + runsPosts(f).length, 0, 'no request of any kind');
  });
});

test('a form that has other input is not overwritten: the user is told to clear it first', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, sent} = await setup(f);
    store.setState({prompt: 'something I am writing'});
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async () => true));
    assert.equal(store.getState().prompt, 'something I am writing');
    assert.equal(toasts.at(-1).error, true);
    assert.equal(sent.length, 0);
  });
});

test('with the images attached again, the form\'s plain generate is still held: the server refuses its plan request, and nothing is sent', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, sent} = await setup(f);
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async () => true));
    store.getState().addReferenceDataUrl(IMAGE);
    assert.equal(store.getState().referenceImages.length, 1);
    const asked = [];
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async (model) => { asked.push(model); return null; }));
    assert.deepEqual(asked, [], 'there is no plan to confirm: the same wish cannot be sent again without naming the attempt');
    assert.equal(sent.length, 0);
    assert.ok(runsPosts(f).length > 0, 'the plan request was made, and it was the one refused');
    assert.match(toasts.at(-1).message, /^Whether the earlier generation of this same request finished is not confirmed/);
  });
});

test('with the images attached again, the same "generate anew" press asks over exactly that attempt and sends the images with it', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, sent} = await setup(f);
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async () => true));
    store.getState().addReferenceDataUrl(IMAGE);
    const asked = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return true; })));
    assert.deepEqual(asked.map((model) => [model.variant, model.attemptIds, model.count]), [['anew', ['att_up'], 1]], 'the usual question, over one attempt');
    assert.ok(asked[0].settings.length > 0, 'it lists what it will send');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].supersedesAttemptId, 'att_up');
    assert.equal(Object.hasOwn(sent[0], 'dryRun'), false);
    assert.deepEqual(sent[0].template.bindings.references, [IMAGE], 'the images are the ones attached again, not the digests of the record');
    assert.equal(sent[0].template.bindings.prompt, 'with a picture');
  });
});

test('other images than the held request\'s are not sent as "generate anew" over that attempt', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, sent} = await setup(f);
    store.setState({uiMode: 'classic', prompt: 'with a picture'});
    store.getState().addReferenceDataUrl('data:image/png;base64,b3RoZXI=');
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return true; }));
    assert.deepEqual(asked, [], 'no question: there is nothing to confirm');
    assert.equal(sent.length, 0);
    assert.equal(toasts.at(-1).error, true);
    assert.match(toasts.at(-1).message, /does not hold the same request/);
  });
});

test('a plan request that fails for another reason is shown as that failure, not as a different request', async () => {
  await withJobTrackingUi(async (f) => {
    const failing = {value: Response.json({error: {code: 'INTERNAL_ERROR', message: 'the server broke'}}, {status: 500})};
    const {store, toasts, sent} = await setup(f, failing);
    store.setState({uiMode: 'classic', prompt: 'with a picture'});
    store.getState().addReferenceDataUrl(IMAGE);
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return true; }));
    assert.deepEqual(asked, []);
    assert.equal(sent.length, 0);
    assert.equal(toasts.at(-1).error, true);
    assert.doesNotMatch(toasts.at(-1).message, /does not hold the same request/);
  });
});

test('a form that already holds other images and another prompt is not taken for the request: the first press asks, then says to clear the form, and nothing is sent', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, sent} = await setup(f);
    store.setState({uiMode: 'classic', prompt: 'something else entirely'});
    store.getState().addReferenceDataUrl('data:image/png;base64,b3RoZXI=');
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return true; }));
    assert.deepEqual(asked.map((model) => [model.variant, model.kind, model.count]), [['notice', 'reattach', 1]], 'the first press is the question about the images, as from an empty form');
    assert.equal(store.getState().prompt, 'something else entirely', 'the form is as it was');
    assert.equal(store.getState().referenceImages.length, 1);
    assert.equal(toasts.at(-1).error, true);
    assert.match(toasts.at(-1).message, /already holds a different prompt or reference images/);
    assert.doesNotMatch(toasts.at(-1).message, /does not hold the same request/);
    assert.equal(sent.length + runsPosts(f).filter((r) => !r.body?.dryRun).length, 0);
  });
});
