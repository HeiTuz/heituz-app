import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {editAgainReadiness, editedBindings} from '../ui/src/lib/editAgainModel.ts';

/**
 * "Edit and run again" (P5b S10): the result's own prompt and settings, edited, then run as a new template run through the same
 * plan, confirmation and follow as the create form. What can be edited, what counts as changed, when a result cannot be run
 * from here, and that the new result remembers the one it came from.
 */
const run = (bindings, over = {}) => ({kind: 'run', bindings, template: 'basic-image@1', workflowHash: 'wf', unresolved: [], ...over});

test('only a result of the form\'s template can be run from here; anything less is a restore', () => {
  assert.equal(editAgainReadiness(null).kind, 'partial');
  assert.equal(editAgainReadiness({kind: 'metadata', bindings: {prompt: 'p'}, template: null, workflowHash: null, unresolved: []}).kind, 'partial');
  assert.equal(editAgainReadiness(run({prompt: 'p'}, {template: null})).kind, 'partial', 'a graph run has no template');
  const ready = editAgainReadiness(run({prompt: 'p'}, {unresolved: [{sha256: 'a', bytes: 1}]}));
  assert.deepEqual([ready.kind, ready.unresolvedUploads], ['ready', 1]);
});

test('the values to run are the result\'s own with the prompt replaced; MPW off leaves its engine and model out, as the form does', () => {
  const original = {prompt: 'a harbour', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high', webSearchEnabled: false};
  const edited = editedBindings(original, 'a harbour at night', {size: '1536x1024', webSearchEnabled: true});
  assert.deepEqual([edited.prompt, edited.size, edited.webSearchEnabled, edited.quality], ['a harbour at night', '1536x1024', true, 'high']);
  const withMpw = {prompt: 'p', mpwEnabled: true, mpwEngine: 'codex', mpwModel: 'gpt-6-luna', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high', format: 'png'};
  const off = editedBindings(withMpw, 'p', {mpwEnabled: false});
  assert.deepEqual([off.mpwEnabled, 'mpwEngine' in off, 'mpwModel' in off], [false, false, false], 'MPW off sends no engine, as the form does');
  assert.deepEqual([editedBindings(withMpw, 'p', {}).mpwEngine, editedBindings(withMpw, 'p', {}).mpwModel], ['codex', 'gpt-6-luna']);
});

const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'oauth', model: 'gpt-6-luna', billing: 'subscription'};
const planStep = (over) => ({stepId: `stp_${over.nodeId}`, ordinal: 0, nodeType: 'image.generate', attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: [], ...over});
const planOf = (requestId) => ({requestId, mode: 'upstream', planHash: 'plan-edit-1', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1}, spend: 1, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [planStep({nodeId: 'image', requestId})], provenance: {workflowHash: 'wf-new', template: {id: 'basic-image', version: 1}, bindings: {}}});
const attempt = (over = {}) => ({attemptId: 'att_x', number: 1, state: 'succeeded', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: 5000, ...over});
const stepView = (requestId, state, over = {}) => ({stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId, disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [], ...over});
const doneRun = (requestId, bindings) => ({schema: 'imggen2.run/1', runId: `run_${requestId}`, requestId, sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state: 'succeeded', createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-edit-1',
  provenance: {workflowHash: 'wf-new', template: {id: 'basic-image', version: 1}, bindings}, summary: null, unchanged: [], spendCap: null,
  steps: [stepView(requestId, 'succeeded', {attempts: [attempt({result: {nodeId: 'n_1', filename: 'harbour-night.png', sha256: 's', bytes: 3}})]})]});
const runsPosts = (f) => f.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/runs');
async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id); }
  await work;
}
function setup(f) {
  const store = f.runtime.useAppStore, posted = [], toasts = [];
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  store.setState({locale: 'en', uiMode: 'classic', activeGenerations: 0, inFlight: [], startInFlightPolling() {}, hydrateHistory() {},
    async addGeneratedHistoryItem(item) { posted.push(item); }, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard() {}});
  return {store, posted, toasts};
}

test('the edited setup goes out as a template run with the user\'s prompt, after the plan was shown, and the new result remembers its original', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, posted} = setup(f);
    const capture = {};
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) { capture.dry = request.body; return Response.json(planOf(request.body.requestId)); }
      capture.submit = request.body;
      return Response.json(planOf(request.body.requestId), {status: 202});
    });
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      return Response.json({runs: id ? [doneRun(id, capture.dry.template.bindings)] : []});
    });
    // The original run used MPW and its account is connected, so the shared MPW stop lets the edited run through.
    f.runtime.useMpwStore.setState({enabled: false, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    const original = {prompt: 'a harbour at dusk', mpwEnabled: true, mpwEngine: 'codex', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high'};
    const bindings = editedBindings(original, 'a harbour at night', {size: '1536x1024'});
    const asked = [];
    const work = f.track(f.runtime.submitFormRunImpl(bindings, store.setState, store.getState, async (model) => { asked.push(model); return {spendCap: null, dontAsk: false}; }, 'harbour.png'));
    await drive(f, work);
    assert.equal(capture.dry.template.bindings.prompt, 'a harbour at night', 'the user\'s prompt, to be refined again by the template if MPW is on');
    assert.equal(capture.dry.template.bindings.size, '1536x1024');
    assert.equal(capture.dry.template.bindings.mpwEnabled, true);
    assert.equal(asked.length, 1, 'the plan was shown before anything started');
    assert.equal(capture.submit.expectedPlanHash, 'plan-edit-1');
    assert.equal(f.requests.filter((r) => r.url.includes('/mpw/')).length, 0, 'the app calls no MPW of its own');
    const result = posted.find(Boolean);
    assert.equal(result.filename, 'harbour-night.png');
    assert.equal(result.parentResultFilename, 'harbour.png');
  });
});

test('the store entry point asks for the plan and, with nobody there to confirm it, starts nothing', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f);
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId)));
    await f.track(f.runtime.submitEditAgain({image: '/generated/harbour.png', filename: 'harbour.png'}, {prompt: 'p', provider: 'oauth', model: 'gpt-6-luna'}));
    assert.deepEqual(runsPosts(f).map((r) => Boolean(r.body.dryRun)), [true], 'only the plan was asked for');
  });
});

test('a result with no parent starts no lineage', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, posted} = setup(f);
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId), {status: request.body.dryRun ? 200 : 202}));
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      return Response.json({runs: id ? [doneRun(id, {prompt: 'p'})] : []});
    });
    await drive(f, f.track(f.runtime.submitFormRunImpl({prompt: 'p', provider: 'oauth'}, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false}))));
    assert.equal(Object.hasOwn(posted.find(Boolean), 'parentResultFilename'), false);
  });
});

test('an edited run with MPW on and no usable account asks for no plan and sends nothing: the stop is on the shared entry, not on the form only', async () => {
  await withJobTrackingUi(async (f) => {
    const {toasts} = setup(f);
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId)));
    f.route('GET', '/api/mpw/status', () => Response.json({connected: {codex: false, claude: false, grok: false}, defaults: {codex: 'gpt-6-luna'}, models: {codex: ['gpt-6-luna']}}));
    // The switch on screen is off; what counts is the MPW setting the edited run carries.
    f.runtime.useMpwStore.setState({enabled: false, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: [], claude: [], grok: []}, connected: {codex: false, claude: false, grok: false}, statusKnown: false});
    const item = {image: '/generated/harbour.png', filename: 'harbour.png'};
    await f.track(f.runtime.submitEditAgain(item, {prompt: 'p', provider: 'oauth', model: 'gpt-6-luna', mpwEnabled: true, mpwEngine: 'codex', mpwModel: 'gpt-6-luna'}));
    assert.equal(runsPosts(f).length, 0, 'not even the dry run');
    assert.deepEqual(toasts.at(-1), {message: 'Prompt polishing runs on your connected account · Connect account', error: true});
    // The edited run switched MPW off: it is not stopped.
    await f.track(f.runtime.submitEditAgain(item, {prompt: 'p', provider: 'oauth', model: 'gpt-6-luna', mpwEnabled: false}));
    assert.deepEqual(runsPosts(f).map((r) => Boolean(r.body.dryRun)), [true], 'the plan was asked for');
  });
});

test('an edited run on a connected account whose saved model that account does not serve says the model is unavailable, not "connect"', async () => {
  await withJobTrackingUi(async (f) => {
    const {toasts} = setup(f);
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId)));
    f.runtime.useMpwStore.setState({enabled: false, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    const item = {image: '/generated/harbour.png', filename: 'harbour.png'};
    await f.track(f.runtime.submitEditAgain(item, {prompt: 'p', provider: 'oauth', mpwEnabled: true, mpwEngine: 'codex', mpwModel: 'gpt-retired'}));
    assert.equal(runsPosts(f).length, 0, 'not even the dry run');
    assert.deepEqual(toasts.at(-1), {message: 'The chosen account is connected, but the chosen prompt polishing model is not available on it · pick another model above', error: true});
  });
});

test('an edited run whose MPW account is connected, but not the engine it carries, is stopped; with that engine connected it goes on to the plan', async () => {
  await withJobTrackingUi(async (f) => {
    const {toasts} = setup(f);
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId)));
    const options = {codex: ['gpt-6-luna'], claude: [], grok: ['grok-5']};
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: 'grok-5'}, modelOptions: options, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    const item = {image: '/generated/harbour.png', filename: 'harbour.png'};
    await f.track(f.runtime.submitEditAgain(item, {prompt: 'p', provider: 'oauth', mpwEnabled: true, mpwEngine: 'grok'}));
    assert.equal(runsPosts(f).length, 0, 'the screen engine is connected, the run\'s is not');
    assert.equal(toasts.length, 1);
    f.runtime.useMpwStore.setState({connected: {codex: true, claude: false, grok: true}});
    await f.track(f.runtime.submitEditAgain(item, {prompt: 'p', provider: 'oauth', mpwEnabled: true, mpwEngine: 'grok'}));
    assert.deepEqual(runsPosts(f).map((r) => Boolean(r.body.dryRun)), [true]);
  });
});
