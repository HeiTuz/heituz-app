import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {runStepRows} from '../ui/src/lib/runStepsModel.ts';

/**
 * What the create form's run leaves for the step bar (P5b S8): the run this window followed is kept in the form's store, step by
 * step as the ledger reports it, and the text MPW wrote reaches the bar and nothing else: the history item the form adds (what the
 * result's metadata is read from) carries the user's own prompt. The real store runs against a fake server; nothing reaches a provider.
 */
const REFINED = 'REFINED-PROMPT-SENTINEL: a harbour at dusk, 35mm';
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'oauth', model: 'gpt-6-luna', billing: 'subscription'};
const planStep = (over) => ({stepId: `stp_${over.nodeId}`, ordinal: 0, nodeType: 'image.generate', attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: [], ...over});
const planOf = (requestId) => ({requestId, mode: 'upstream', planHash: 'plan-steps-1', summary: {run: 2, reuse: 0, unchanged: 0, estimate: {byUnit: {images: 1, text: 1}, spend: 1, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [planStep({nodeId: 'mpw', nodeType: 'mpw.enhance', requestId: `${requestId}.0`}), planStep({nodeId: 'image', requestId})], provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {}}});
const attempt = (over = {}) => ({attemptId: 'att_x', number: 1, state: 'succeeded', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, results: [], resultText: null, createdAt: 1000, submittedAt: 1001, finishedAt: 5000, ...over});
const stepView = (requestId, nodeId, state, over = {}) => ({stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType: nodeId === 'image' ? 'image.generate' : 'mpw.enhance', requestId, disposition: 'run', dependsOn: [], estimate: nodeId === 'image' ? estimate : {unit: 'text', amount: 1, source: 'subscription-text-count'},
  reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [], ...over});
const runView = (requestId, state, steps) => ({schema: 'imggen2.run/1', runId: `run_${requestId}`, requestId, sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state, createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-steps-1',
  provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour at dusk', provider: 'oauth', mpwEnabled: true}}, summary: null, unchanged: [], spendCap: null, steps});
const promptDone = (id) => stepView(`${id}.0`, 'mpw', 'succeeded', {resultText: REFINED, attempts: [attempt({resultText: REFINED})]});
const imageDone = (id) => stepView(id, 'image', 'succeeded', {attempts: [attempt({result: {nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}, results: [{nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}]})]});

async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, t] of f.timers) if (t.delay === 1000) await f.runTimer(id); }
  await work;
}

test('the followed run is kept step by step for the bar, and the refined prompt is in no history item the form adds', async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore, posted = [], seen = [];
    f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
    store.setState({locale: 'en', uiMode: 'classic', prompt: 'a harbour at dusk', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null,
      quality: 'high', format: 'png', moderation: 'low', reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false,
      providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
      getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem(item) { posted.push(item); }, showToast() {}, showErrorCard() {}});
    f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
    f.runtime.useFormRunStore.subscribe((state, previous) => { if (state.run && state.run !== previous.run) seen.push(runStepRows(state.run).map((row) => row.state).join('/')); });
    f.route('POST', '/api/runs', (request) => Response.json(planOf(request.body.requestId), {status: request.body.dryRun ? 200 : 202}));
    const views = [
      (id) => runView(id, 'running', [stepView(`${id}.0`, 'mpw', 'submitting', {attempts: [attempt({state: 'submitting', finishedAt: null})]}), stepView(id, 'image', 'planned')]),
      (id) => runView(id, 'running', [promptDone(id), stepView(id, 'image', 'accepted', {attempts: [attempt({state: 'accepted', finishedAt: null})]})]),
      (id) => runView(id, 'succeeded', [promptDone(id), imageDone(id)]),
    ];
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      const view = views.length > 1 ? views.shift() : views[0];
      return Response.json({runs: id ? [view(id)] : []});
    });
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false}))));
    assert.deepEqual(seen, ['running/waiting', 'done/running', 'done/done'], 'the bar read each state of the run in turn');
    const kept = f.runtime.useFormRunStore.getState().run;
    assert.ok(kept, 'the finished run stays for the bar after the follow ended');
    const rows = runStepRows(kept);
    assert.deepEqual(rows.map((row) => row.charge?.kind), ['text', 'subscription']);
    assert.equal(rows[0].refinedPrompt, REFINED);
    // The result the form adds to the history, which the result's metadata reads, carries the user's words only.
    assert.equal(posted.length, 1);
    assert.equal(posted[0].prompt, 'a harbour at dusk');
    assert.doesNotMatch(JSON.stringify(posted[0]), /SENTINEL/);
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

/** The store as the form leaves it, a fake server that plans and accepts, and a way to step the follower one poll at a time. */
function setup(f) {
  const store = f.runtime.useAppStore, toasts = [], posted = [], ids = {};
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  store.setState({locale: 'en', uiMode: 'classic', prompt: 'a harbour at dusk', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null,
    quality: 'high', format: 'png', moderation: 'low', reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false,
    providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    getResolvedSize() { return '1024x1024'; }, startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem(item) { posted.push(item); },
    showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard() {}});
  f.runtime.useMpwStore.setState({enabled: true, engine: 'codex', models: {codex: 'gpt-6-luna', claude: '', grok: ''}, modelOptions: {codex: ['gpt-6-luna'], claude: [], grok: []}, connected: {codex: true, claude: false, grok: false}, statusKnown: true});
  f.route('POST', '/api/runs', (request) => {
    if (!request.body.dryRun) ids.own = request.body.requestId;
    return Response.json(planOf(request.body.requestId), {status: request.body.dryRun ? 200 : 202});
  });
  return {store, toasts, posted, ids};
}
async function tick(f, times) {
  for (let i = 0; i < times; i++) { await setImmediate(); for (const [id, t] of f.timers) if (t.delay === 1000) await f.runTimer(id); }
}
const barRequestId = (f) => f.runtime.useFormRunStore.getState().run?.requestId ?? null;
const barStates = (f) => runStepRows(f.runtime.useFormRunStore.getState().run).map((row) => row.state).join('/');
const answerWith = (views, listed) => (request) => {
  const url = new URL(request.url), id = url.searchParams.get('requestId');
  if (id) return Response.json({runs: [views[id] ? views[id]() : views.own(id)]});
  const states = (url.searchParams.get('state') ?? '').split(',');
  return Response.json({runs: listed().filter((run) => states.includes(run.state))});
};

test('a request in doubt is read again when the user checks again, and the bar then says what the ledger says now, not what it said when the follow ended', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, ids} = setup(f);
    const doubt = (id) => runView(id, 'unknown', [promptDone(id), stepView(id, 'image', 'unknown', {attempts: [attempt({attemptId: 'att_doubt', state: 'unknown', stage: 'settled', reasonCode: 'NETWORK_FAILED', reconcilable: true, finishedAt: null})]})]);
    let current = doubt;
    f.route('GET', '/api/runs', answerWith({own: (id) => current(id)}, () => (ids.own ? [current(ids.own)] : [])));
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false}))));
    assert.equal(barStates(f), 'done/unknown');
    assert.equal(runStepRows(f.runtime.useFormRunStore.getState().run)[1].charge.kind, 'unknown', 'the bar asks whether it was billed');
    await tick(f, 5);
    const [hold] = f.runtime.useFormRunStore.getState().templateHolds;
    assert.equal(hold.hold.attemptId, 'att_doubt', 'the home list holds the same request');
    // The lookup finds the image: the ledger now says succeeded, and the toast says the hold is settled.
    current = (id) => runView(id, 'succeeded', [promptDone(id), imageDone(id)]);
    f.route('POST', `/api/runs/${ids.own}/reconcile`, () => Response.json({action: 'settled', lookupStarted: false, run: null}));
    await f.track(f.runtime.reconcileTemplateHoldImpl('att_doubt', store.setState, store.getState));
    assert.deepEqual(toasts.at(-1), {message: 'Found the result.', error: false}, 'the toast says it is settled');
    assert.equal(barStates(f), 'done/done', 'and so does the bar, with no doubt left in it');
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('a run another window started, followed while this window follows its own, leaves the bar on the run the user started', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, ids} = setup(f);
    const seen = new Set();
    let ownDone = false, otherDone = false;
    const other = (id) => runView(id, otherDone ? 'succeeded' : 'running', otherDone ? [promptDone(id), imageDone(id)]
      : [promptDone(id), stepView(id, 'image', 'accepted', {attempts: [attempt({state: 'accepted', finishedAt: null})]})]);
    const own = (id) => (ownDone ? runView(id, 'succeeded', [promptDone(id), imageDone(id)])
      : runView(id, 'running', [stepView(`${id}.0`, 'mpw', 'submitting', {attempts: [attempt({state: 'submitting', finishedAt: null})]}), stepView(id, 'image', 'planned')]));
    f.route('GET', '/api/runs', answerWith({own, form_other: other}, () => [other('form_other')]));
    f.runtime.useFormRunStore.subscribe((state, previous) => { if (state.run !== previous.run) seen.add(state.run?.requestId ?? null); });
    const work = f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false})));
    for (let i = 0; i < 40 && barRequestId(f) === null; i++) await tick(f, 1);
    assert.equal(barRequestId(f), ids.own, 'the bar follows the run the user started');
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    await tick(f, 6);
    otherDone = true;
    await tick(f, 4);
    assert.equal(barRequestId(f), ids.own, 'the other run did not take the bar');
    assert.deepEqual([...seen], [ids.own], 'and the bar was never emptied or shown another run in between');
    ownDone = true;
    await drive(f, work);
    await tick(f, 3);
    assert.equal(barStates(f), 'done/done');
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('a follow that gives up on a run still going does not leave the bar saying it is running', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, ids} = setup(f);
    const going = (id) => runView(id, 'running', [promptDone(id), stepView(id, 'image', 'accepted', {attempts: [attempt({state: 'accepted', finishedAt: null})]})]);
    f.route('GET', '/api/runs', answerWith({own: going}, () => []));
    const work = f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false})));
    for (let i = 0; i < 40 && barRequestId(f) === null; i++) await tick(f, 1);
    assert.equal(barStates(f), 'done/running');
    f.setNow(f.now() + 3 * 60 * 60_000);
    await drive(f, work);
    assert.equal(barRequestId(f), null, 'nobody is reading the run any more, so the bar claims nothing about it');
    assert.ok(ids.own);
    f.runtime.useMpwStore.setState({enabled: false});
  });
});

test('a classic request made after a finished form run empties the bar, so it never speaks of the earlier run', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, ids} = setup(f);
    const done = (id) => runView(id, 'succeeded', [promptDone(id), imageDone(id)]);
    f.route('GET', '/api/runs', answerWith({own: done}, () => []));
    await drive(f, f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState, async () => ({spendCap: null, dontAsk: false}))));
    assert.equal(barRequestId(f), ids.own, 'the finished run stays on the bar after its follow ended');
    const classic = [];
    store.setState({count: 2, runGenerate: async () => { classic.push(barRequestId(f)); }});
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState));
    assert.deepEqual(classic, [null], 'the classic request started with nothing of the earlier run on the bar');
    assert.equal(barRequestId(f), null);
    f.runtime.useMpwStore.setState({enabled: false});
  });
});
