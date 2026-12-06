import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {buildServerModelCapabilities} from '../lib/modelCapabilities.ts';

/**
 * The create form as a template run (P5b S7): the form's values go to the server as the bindings of `basic-image`, the plan is
 * asked for and shown first, only the confirmed plan starts, and the run is followed in the ledger until its result lands in the
 * history. The real store runs against a fake server; nothing reaches a provider. The app builds no provider request and calls
 * no MPW of its own: MPW is one of the template's steps and the server runs it.
 */
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'oauth', model: 'gpt-6-luna', billing: 'subscription'};
const planStep = (over) => ({stepId: `stp_${over.nodeId}`, ordinal: 0, nodeType: 'image.generate', attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: [], ...over});
const planOf = (requestId, over = {}) => ({requestId, mode: 'upstream', planHash: 'plan-form-1', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1}, spend: 1, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [planStep({nodeId: 'image', requestId})], provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {}}, ...over});
const attempt = (over = {}) => ({attemptId: 'att_x', number: 1, state: 'succeeded', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: 5000, ...over});
const stepView = (requestId, nodeId, state, over = {}) => ({stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType: nodeId === 'image' ? 'image.generate' : 'mpw.enhance', requestId, disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [], ...over});
const runView = (requestId, state, steps, over = {}) => ({schema: 'imggen2.run/1', runId: `run_${requestId}`, requestId, sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state, createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-form-1',
  provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour at dusk', provider: 'oauth'}}, summary: null, unchanged: [], spendCap: null, steps, ...over});
const done = (requestId) => runView(requestId, 'succeeded', [stepView(requestId, 'image', 'succeeded', {attempts: [attempt({result: {nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}})]})]);
const runsPosts = (f) => f.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/runs');
const yes = (asked, over = {}) => async (model) => { asked.push(model); return {spendCap: null, dontAsk: false, ...over}; };
async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, t] of f.timers) if (t.delay === 1000) await f.runTimer(id); }
  await work;
}
function setup(f, over = {}) {
  const store = f.runtime.useAppStore, toasts = [], posted = [];
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null});
  store.setState({locale: 'en', uiMode: 'classic', prompt: 'a harbour at dusk', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null,
    quality: 'high', format: 'png', moderation: 'low', reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false,
    providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    // The library already holds earlier results, so a finished run is the plain line these tests read (a first result ever says more, tests/completion-toast.test.ts).
    history: [{filename: 'earlier-a.png'}, {filename: 'earlier-b.png'}],
    getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {},
    async runGenerate(size) { posted.push(['classic', size]); },
    async addGeneratedHistoryItem(item) { posted.push(['history', item]); },
    showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard(code) { toasts.push({card: code}); }, ...over});
  return {store, toasts, posted};
}
function serve(f, {views, capture = {}}) {
  f.route('POST', '/api/runs', (request) => {
    if (request.body.dryRun) { capture.dry = request.body; return Response.json(planOf(request.body.requestId)); }
    capture.submit = request.body;
    return Response.json(planOf(request.body.requestId), {status: 202});
  });
  f.route('GET', '/api/runs', (request) => {
    const id = new URL(request.url).searchParams.get('requestId');
    const view = views.length > 1 ? views.shift() : views[0];
    return Response.json({runs: id ? [typeof view === 'function' ? view(id) : view] : []});
  });
  return capture;
}

test('a plain form is a template run: the plan is asked for, shown, and exactly that plan is started; the result lands in the history', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, posted, toasts} = setup(f);
    const capture = serve(f, {views: [(id) => runView(id, 'running', [stepView(id, 'image', 'submitting', {attempts: [attempt({state: 'submitting', finishedAt: null})]})]), done]});
    const asked = [];
    const work = f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes(asked)));
    await drive(f, work);
    // The plan came first, as a template with the values of the form and nothing else: no session, no provider request, no panel settings.
    assert.equal(capture.dry.dryRun, true);
    assert.deepEqual(capture.dry.template.id, 'basic-image');
    assert.equal(capture.dry.template.version, 1);
    assert.equal(capture.dry.template.bindings.prompt, 'a harbour at dusk');
    assert.equal(capture.dry.template.bindings.provider, 'oauth');
    assert.equal(capture.dry.template.bindings.model, 'gpt-6-luna');
    assert.equal(capture.dry.template.bindings.size, '1024x1024');
    for (const key of Object.keys(capture.dry.template.bindings)) assert.ok(f.runtime.FORM_KEYS.includes(key), `${key} is a key of the template`);
    for (const key of ['sessionId', 'graphVersion', 'targets', 'mode', 'settings', 'nodeInputs', 'nodeRequests']) assert.equal(Object.hasOwn(capture.dry, key), false, key);
    // What was shown is the model of that plan, and the submission carries its hash and the same values and id.
    assert.equal(asked.length, 1);
    assert.equal(asked[0].planHash, 'plan-form-1');
    assert.equal(asked[0].counts.run, 1);
    assert.equal(capture.submit.expectedPlanHash, 'plan-form-1');
    assert.equal(capture.submit.requestId, capture.dry.requestId);
    assert.equal(Object.hasOwn(capture.submit, 'dryRun'), false);
    assert.deepEqual(capture.submit.template, capture.dry.template);
    assert.equal(runsPosts(f).length, 2);
    // The form never builds or prepares anything itself.
    assert.equal(f.requests.filter((r) => r.url.includes('/mpw/prepare')).length, 0, 'the template path does not call prepareMpwGeneration');
    assert.equal(f.requests.filter((r) => r.url.endsWith('/api/generate')).length, 0);
    assert.deepEqual(posted.filter((entry) => entry[0] === 'classic'), []);
    // The result is in the history, and the running request was shown where the app shows one, then taken away.
    const item = posted.find((entry) => entry[0] === 'history')[1];
    assert.equal(item.filename, 'harbour.png');
    assert.equal(item.image, '/generated/harbour.png');
    assert.equal(item.prompt, 'a harbour at dusk');
    assert.equal(item.requestId, capture.dry.requestId);
    assert.equal(store.getState().activeGenerations, 0);
    assert.deepEqual(store.getState().inFlight, []);
    assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
    assert.match(toasts.at(-1).message, /^Generated in [\d.]+s\.$/);
    assert.equal(toasts.at(-1).error, false);
  });
});

test('refusing the plan sends nothing more, and leaves the form free to try again', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    serve(f, {views: [done]});
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => null));
    assert.equal(runsPosts(f).length, 1, 'only the dry run');
    assert.equal(f.requests.filter((r) => r.method === 'GET').length, 0, 'and no run to follow');
    assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
    assert.equal(store.getState().activeGenerations, 0);
  });
});

test('MPW is a switch on the template, not a call of the app: on, the bindings carry engine and model and still no /mpw/prepare', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    const capture = serve(f, {views: [done]});
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([]))));
    const bindings = capture.dry.template.bindings;
    assert.equal(bindings.mpwEnabled, true);
    assert.equal(bindings.mpwEngine, 'codex');
    assert.equal(bindings.mpwModel, 'gpt-6-luna');
    assert.equal(f.requests.filter((r) => r.url.includes('/mpw/')).length, 0);
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('MPW on with no usable account stops the press: no plan is asked for, nothing is sent, and the toast says MPW needs a connected account', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, posted} = setup(f);
    const capture = serve(f, {views: [done]});
    const connected = {codex: false, claude: false, grok: false};
    let statusReads = 0;
    f.route('GET', '/api/mpw/status', () => { statusReads += 1; return Response.json({connected, defaults: {codex: 'gpt-6-luna'}, models: {codex: ['gpt-6-luna']}}); });
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected, statusKnown: false});
    // The accounts have not been read yet: they are read first, and the answer (not the starting value) decides.
    await f.track(f.runtime.generateImpl(store.setState, store.getState));
    assert.equal(statusReads, 1);
    assert.equal(runsPosts(f).length, 0, 'not even the dry run');
    assert.equal(f.requests.filter((r) => r.url.includes('/mpw/prepare') || r.url.endsWith('/api/generate')).length, 0);
    assert.deepEqual(posted, []);
    assert.deepEqual(toasts.at(-1), {message: 'Prompt polishing runs on your connected account · Connect account', error: true});
    assert.equal(capture.dry, undefined);
    // Pressed again, the answer is already known: no second read.
    await f.track(f.runtime.generateImpl(store.setState, store.getState));
    assert.equal(statusReads, 1);
    assert.equal(runsPosts(f).length, 0);
    // With MPW off the same press plans as before; MPW was never silently dropped from a request that asked for it.
    f.runtime.useMpwStore.setState({enabled: false});
    await drive(f, f.track(f.runtime.generateImpl(store.setState, store.getState)));
    assert.equal(capture.dry.template.bindings.mpwEnabled, false);
    assert.equal(runsPosts(f).length, 1, 'the plan was asked for (nobody answers the dialog here, so nothing is started)');
  });
});

test('a policy refusal of a form request on a credits model carries the credits line on the error card; an own-account model does not', async () => {
  await withJobTrackingUi(async (f) => {
    const cards = [];
    const {store} = setup(f, {showErrorCard(code, params) { cards.push({code, message: params?.fallbackMessage ?? ''}); }});
    const line = JSON.parse(await readFile(new URL('../ui/src/i18n/en.json', import.meta.url), 'utf8')).credits.policyNotice;
    f.route('POST', '/api/runs', () => Response.json({error: {code: 'MODERATION_REFUSED', message: 'blocked by policy'}}, {status: 422}));
    store.setState({modelCapabilities: [{lane: 'fal', model: 'fal-nb2', renderer: null, billing: 'credits'}]});
    const send = (provider, model) => f.track(f.runtime.submitFormRunImpl({prompt: 'a harbour', mpwEnabled: false, provider, model}, store.setState, store.getState, async () => null));
    await drive(f, send('fal', 'fal-nb2'));
    assert.equal(cards.length, 1);
    assert.ok(cards[0].message.endsWith(line), 'the refused plan request: the line closes the card text');
    await drive(f, send('oauth', 'gpt-6-luna'));
    assert.equal(cards.length, 2);
    assert.equal(cards[1].message.includes(line), false, 'an own-account model gets no credits line');
  });
});

test('MPW on with a connected account that does not serve the saved model stops the press and says so, not "connect an account"', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    serve(f, {views: [done]});
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-retired', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    await f.track(f.runtime.generateImpl(store.setState, store.getState));
    assert.equal(runsPosts(f).length, 0, 'not even the dry run');
    assert.deepEqual(toasts.at(-1), {message: 'The chosen account is connected, but the chosen prompt polishing model is not available on it · pick another model above', error: true});
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('MPW on with a connected account is not stopped: the press goes on to the plan', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    const capture = serve(f, {views: [done]});
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    await drive(f, f.track(f.runtime.generateImpl(store.setState, store.getState)));
    assert.equal(capture.dry.template.bindings.mpwEnabled, true);
    assert.equal(runsPosts(f).length, 1, 'the plan was asked for');
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('a policy refusal of a form run billed in credits ends on the error card with the one policy line; on the own account it does not', async () => {
  const policy = 'Requests that run into content policies may use up credits unnecessarily.';
  const refused = (id) => runView(id, 'failed', [stepView(id, 'image', 'failed', {reasonCode: 'MODERATION_REFUSED', reason: 'blocked',
    attempts: [attempt({state: 'failed', reasonCode: 'MODERATION_REFUSED', reason: 'blocked', finishedAt: 5000})]})], {finishedAt: 5000});
  for (const [provider, imageModel, expectLine] of [['fal', 'nano-banana-2', true], ['oauth', 'gpt-6-luna', false]]) {
    await withJobTrackingUi(async (f) => {
      const cards = [];
      const {store} = setup(f, {provider, imageModel, modelCapabilities: buildServerModelCapabilities(12).capabilities,
        showErrorCard(code, params) { cards.push({code, text: params?.fallbackMessage ?? ''}); }});
      serve(f, {views: [refused]});
      await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([]))));
      assert.equal(cards.length, 1, provider);
      assert.equal(cards[0].code, 'MODERATION_REFUSED');
      assert.equal(cards[0].text.includes(policy), expectLine, `${provider}: the policy line ${expectLine ? 'closes' : 'is not on'} the card`);
    });
  }
});

test('the same values pressed again while the first run is under way are refused here', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    serve(f, {views: [done]});
    const gate = f.defer();
    const first = f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async (model) => { await gate.promise; return {spendCap: null, dontAsk: false, model}; }));
    for (let i = 0; i < 20; i++) await setImmediate();
    assert.equal(Object.keys(f.runtime.useFormRunStore.getState().active).length, 1, 'the wish is claimed while the plan waits for the user');
    const before = runsPosts(f).length;
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([])));
    assert.equal(runsPosts(f).length, before, 'nothing was sent for the same values');
    assert.deepEqual(toasts.at(-1), {message: 'The same request is already running', error: true});
    // The route says so for the button.
    assert.equal(f.runtime.bindingsKeyOf(f.runtime.formBindingsOf(f.runtime.formSourceOf(store.getState()))) in f.runtime.useFormRunStore.getState().active, true);
    gate.resolve(undefined);
    await drive(f, first);
    assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
  });
});

test('a form run with MPW on stays in the in-flight list while the server has no job under its id yet, and ends with the count it started from', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    store.setState({startInFlightPolling: () => f.runtime.startInFlightPollingImpl(store.setState, store.getState)});
    let over = false;
    let requestId = null;
    // The engine names the MPW step's job `<requestId>.0`; the image step's job (the request id itself) is only registered after it.
    f.route('GET', '/api/inflight', () => Response.json({jobs: requestId ? [{requestId: `${requestId}.0`, kind: 'node', startedAt: 1, prompt: 'p', phase: 'mpw'}] : [], terminalJobs: []}));
    f.route('GET', '/api/history', () => Response.json({items: []}));
    serve(f, {views: [(id) => { requestId = id; return over ? done(id) : runView(id, 'running', [stepView(id, 'image', 'pending')]); }]});
    const work = f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([])));
    for (let i = 0; i < 100 && store.getState().inFlight.length === 0; i++) await setImmediate();
    assert.equal(store.getState().inFlight.length, 1, 'the running request is listed');
    // The MPW step takes longer than the poll's grace for a request it cannot find on the server.
    f.setNow(Date.now() + 20_000);
    const poll = [...f.timers].find(([, timer]) => timer.kind === 'interval' && timer.delay === 1500);
    assert.ok(poll, 'the in-flight poll is running');
    await f.track(f.runTimer(poll[0]));
    assert.equal(store.getState().inFlight.length, 1, 'the poll did not judge the form run gone');
    assert.equal(store.getState().activeGenerations, 1);
    over = true;
    await drive(f, work);
    assert.equal(store.getState().inFlight.length, 0);
    assert.equal(store.getState().activeGenerations, 0);
  });
});

test('a form the template does not carry keeps the classic request: nothing is asked of /api/runs', async () => {
  await withJobTrackingUi(async (f) => {
    for (const over of [{count: 2}, {provider: 'kie', imageModel: 'gpt-image-2-text-to-image'}, {storyboardActive: true}]) {
      const {store, posted} = setup(f, over);
      await f.track(f.runtime.runCreateImpl('2048x2048', store.setState, store.getState, yes([])));
      assert.deepEqual(posted, [['classic', '2048x2048']], JSON.stringify(over));
    }
    assert.equal(runsPosts(f).length, 0);
  });
});

test('a run that ends in doubt is a notice, not an error with a way to resend', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      if (url.searchParams.get('state')) return Response.json({runs: []});
      const id = url.searchParams.get('requestId');
      return Response.json({runs: [runView(id, 'unknown', [stepView(id, 'image', 'unknown', {attempts: [attempt({state: 'unknown', stage: 'settled', reasonCode: 'NETWORK_FAILED', finishedAt: null})]})])]});
    });
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId), {status: request.body.dryRun ? 200 : 202}));
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([]))));
    assert.deepEqual(toasts.at(-1), {message: 'Job tracking expired; upstream completion is unknown. Inspect history before retrying.', error: true});
    assert.equal(f.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/runs').length, 2, 'it did not resend');
  });
});

test('the requests in doubt are read from the ledger and listed; "check again" only reads, and "generate anew" names the one attempt after the dialog says yes', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const held = runView('form_old', 'unknown', [stepView('form_old', 'image', 'unknown', {attempts: [attempt({attemptId: 'att_old', state: 'unknown', stage: 'settled', reasonCode: 'NETWORK_FAILED', reconcilable: true, finishedAt: null})]})]);
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      if (url.searchParams.get('state')) return Response.json({runs: [held]});
      return Response.json({runs: [held]});
    });
    const reconciles = [];
    f.route('POST', '/api/runs/form_old/reconcile', (request) => { reconciles.push(request.url); return Response.json({action: 'still-unknown', lookupStarted: false, run: held}); });
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId), {status: 202}));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const [entry] = f.runtime.useFormRunStore.getState().templateHolds;
    assert.equal(entry.hold.attemptId, 'att_old');
    assert.equal(entry.hold.prompt, 'a harbour at dusk');
    // Check again: a read, never a submission.
    await f.track(f.runtime.reconcileTemplateHoldImpl('att_old', store.setState, store.getState));
    assert.equal(reconciles.length, 1);
    assert.equal(runsPosts(f).length, 0);
    assert.equal(toasts.at(-1).error, true, 'still not known');
    // Generate anew: refused by the dialog, nothing is sent; accepted, the one attempt is named.
    const models = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_old', store.setState, store.getState, async (model) => { models.push(model); return false; }));
    assert.equal(runsPosts(f).length, 0);
    assert.deepEqual(models.map((model) => [model.variant, model.attemptIds, model.count]), [['anew', ['att_old'], 1]]);
    const sent = [];
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId));
      sent.push(request.body);
      return Response.json(planOf(request.body.requestId), {status: 202});
    });
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      const id = url.searchParams.get('requestId');
      return Response.json({runs: id && id !== 'form_old' ? [done(id)] : [held]});
    });
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_old', store.setState, store.getState, async () => true)));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].supersedesAttemptId, 'att_old');
    assert.equal(Object.hasOwn(sent[0], 'dryRun'), false);
    assert.deepEqual(sent[0].template.bindings, {prompt: 'a harbour at dusk', provider: 'oauth'}, 'the values come from the run\'s own record');
  });
});

test('a request that carried an uploaded image cannot be sent again from its record: the user is asked, and nothing is sent (the form flow is tests/reattach-flow.test.mjs)', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    const held = runView('form_up', 'unknown', [stepView('form_up', 'image', 'unknown', {attempts: [attempt({attemptId: 'att_up', state: 'unknown', reasonCode: 'NETWORK_FAILED', reconcilable: true, finishedAt: null})]})],
      {provenance: {workflowHash: 'wf-up', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'with a picture', references: [{sha256: 'a'.repeat(64), bytes: 9}]}}});
    f.route('GET', '/api/runs', () => Response.json({runs: [held]}));
    f.route('POST', '/api/runs', () => Response.json({}, {status: 202}));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const asked = [];
    await f.track(f.runtime.generateTemplateAnewImpl('att_up', store.setState, store.getState, async (model) => { asked.push(model); return false; }));
    assert.deepEqual(asked.map((model) => [model.variant, model.kind, model.count]), [['notice', 'reattach', 1]], 'it is a question about the images, not the usual spend dialog');
    assert.equal(runsPosts(f).length, 0);
  });
});

test('the generate button reaches the template path through the store, and with no dialog on screen nothing is started', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, posted} = setup(f);
    const capture = serve(f, {views: [done]});
    await f.track(store.getState().generate());
    assert.equal(runsPosts(f).length, 1, 'the plan was asked for and nobody was there to confirm it');
    assert.equal(capture.dry.dryRun, true);
    assert.equal(f.requests.filter((r) => r.url.endsWith('/api/generate')).length, 0);
    assert.deepEqual(posted, []);
    assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
  });
});

const heldRun = () => runView('form_old', 'unknown', [stepView('form_old', 'image', 'unknown', {attempts: [attempt({attemptId: 'att_old', state: 'unknown', stage: 'settled', reasonCode: 'NETWORK_FAILED', reconcilable: true, finishedAt: null})]})]);
/** A later run that replaced the held attempt (an explicit "generate anew"). */
const replacement = (state, attemptState, over = {}) => runView('form_new', state, [stepView('form_new', 'image', attemptState, {attempts: [attempt({attemptId: 'att_new', state: attemptState, supersedes: 'att_old', ...over})]})]);
const stateOf = (request) => new URL(request.url).searchParams.get('state');
const planChanged = () => Response.json({error: {code: 'PLAN_CHANGED', message: 'the plan is not the one confirmed'}}, {status: 409});

test('a plan the server refuses as changed is planned again and shown again with a notice; the old answer is never reused', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const hashes = ['plan-A', 'plan-B'], submitted = [];
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId, {planHash: hashes.shift()}));
      submitted.push(request.body);
      return submitted.length === 1 ? planChanged() : Response.json(planOf(request.body.requestId), {status: 202});
    });
    f.route('GET', '/api/runs', (request) => Response.json({runs: stateOf(request) ? [] : [done(new URL(request.url).searchParams.get('requestId'))]}));
    const asked = [];
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes(asked))));
    assert.deepEqual(asked.map((model) => [model.planHash, model.notice]), [['plan-A', null], ['plan-B', 'changed']]);
    assert.deepEqual(submitted.map((body) => body.expectedPlanHash), ['plan-A', 'plan-B'], 'each start carries the hash of the plan that was shown just before it');
    assert.equal(toasts.some((toast) => /Not run: the plan/.test(toast.message ?? '')), false, 'no toast: the dialog said it');
    assert.match(toasts.at(-1).message, /^Generated in/);
  });
});

test('refusing the replanned plan sends nothing more, and a plan that keeps changing ends with the notice instead of asking without end', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const submitted = [];
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId, {planHash: `plan-${submitted.length}`}));
      submitted.push(request.body);
      return planChanged();
    });
    let calls = 0;
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => (++calls === 1 ? {spendCap: null, dontAsk: false} : null)));
    assert.equal(submitted.length, 1, 'the second plan was refused by the user: no second start');
    assert.deepEqual(f.runtime.useFormRunStore.getState().active, {});
    const asked = [];
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes(asked)));
    assert.equal(asked.length, 4, 'the plan and three plans again, then it stops');
    assert.match(toasts.at(-1).message, /^Not run: the plan is not the one you confirmed/);
  });
});

test('a request that matches one in doubt is held in the plan, and a refusal speaks of the request, not of a node', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    f.route('GET', '/api/runs', () => Response.json({runs: [heldRun()]}));
    const submitted = [];
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId));
      submitted.push(request.body);
      return Response.json({error: {code: 'RUN_STEP_UNCERTAIN', message: 'held'}}, {status: 409});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().templateHolds.length, 1);
    const asked = [];
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async (model) => { asked.push(model); return null; }));
    assert.equal(asked[0].blocked, 'held', 'the same values as a request in doubt: the plan cannot be confirmed from here');
    assert.deepEqual(asked[0].rows.map((row) => row.action), ['held']);
    assert.equal(submitted.length, 0);
    // Where the client could not tell (the list was not known yet), the server's refusal is shown in the form's words.
    f.runtime.useFormRunStore.setState({templateHolds: []});
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, yes([])));
    assert.equal(submitted.length, 1);
    assert.match(toasts.at(-1).message, /^Whether the earlier generation of this same request finished is not confirmed/);
    assert.doesNotMatch(toasts.at(-1).message, /node/i);
  });
});

test('a request in doubt that a later "generate anew" run settled is no longer listed, although that run is not "not over"', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    const answers = {succeeded: []};
    f.route('GET', '/api/runs', (request) => Response.json({runs: stateOf(request) === 'succeeded' ? answers.succeeded : [heldRun()]}));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.deepEqual(f.runtime.useFormRunStore.getState().templateHolds.map((entry) => entry.hold.attemptId), ['att_old'], 'nothing replaced it: still in doubt');
    answers.succeeded = [replacement('succeeded', 'succeeded')];
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.deepEqual(f.runtime.useFormRunStore.getState().templateHolds, [], 'the server counts the replaced request as settled, and so does the list');
    const reads = f.requests.filter((r) => r.method === 'GET').map((r) => stateOf(r));
    assert.ok(reads.includes('succeeded'));
    f.requests.length = 0;
    f.route('GET', '/api/runs', () => Response.json({runs: []}));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    // The runs not over are read, and the ended ones once for a restart notice (a run an app restart canceled is over and in no hold list); succeeded runs are not.
    assert.deepEqual(f.requests.filter((r) => r.method === 'GET').map((r) => stateOf(r)), ['unknown,blocked_unknown,running,awaiting_user', 'failed,canceled'], 'with nothing in doubt the succeeded runs are not read');
  });
});

test('"generate anew" is one at a time per request: a second press adds no dialog, and the row shows the replacement working until it ends', {timeout: 15000}, async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const phase = {sent: false, finished: false};
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      if (id === 'form_old') return Response.json({runs: [heldRun()]});
      if (id) return Response.json({runs: [phase.finished ? replacement('succeeded', 'succeeded', {result: {nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}}) : replacement('running', 'submitting', {stage: 'sent', finishedAt: null})]});
      if (stateOf(request) === 'succeeded') return Response.json({runs: phase.finished ? [replacement('succeeded', 'succeeded')] : []});
      return Response.json({runs: phase.finished ? [heldRun()] : phase.sent ? [heldRun(), replacement('running', 'submitting', {stage: 'sent', finishedAt: null})] : [heldRun()]});
    });
    const sent = [];
    f.route('POST', '/api/runs', (request) => {
      if (request.body.dryRun) return Response.json(planOf(request.body.requestId));
      sent.push(request.body);
      phase.sent = true;
      return Response.json(planOf(request.body.requestId), {status: 202});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const gate = f.defer();
    const dialogs = [];
    const first = f.track(f.runtime.generateTemplateAnewImpl('att_old', store.setState, store.getState, async (model) => { dialogs.push(model); await gate.promise; return true; }));
    for (let i = 0; i < 20; i++) await setImmediate();
    await f.track(f.runtime.generateTemplateAnewImpl('att_old', store.setState, store.getState, async (model) => { dialogs.push(model); return true; }));
    assert.equal(dialogs.length, 1, 'the second press opened no second dialog');
    assert.deepEqual(toasts.at(-1), {message: 'The same request is already running', error: true});
    gate.resolve(undefined);
    for (let i = 0; i < 50; i++) await setImmediate();
    assert.equal(sent.length, 1);
    assert.equal(f.runtime.useFormRunStore.getState().templateHolds[0]?.anewRunning, true, 'while the replacement works, the row says so (and offers no second "generate anew")');
    phase.finished = true;
    await drive(f, first);
    assert.equal(sent.length, 1, 'still one call');
    assert.deepEqual(f.runtime.useFormRunStore.getState().templateHolds, [], 'the replacement succeeded: the request is settled');
  });
});
