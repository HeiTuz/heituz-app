import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * Answering a review step (P5b S13), with the real store against a fake server: the question comes first, the answer is posted
 * once however often the buttons are pressed, a no sends nothing, and what the ledger says afterwards (not the click) is what the bar and the
 * list show. Nothing reaches a provider.
 */
const estimate = {unit: 'credits', amount: 5, source: 'fixture'};
const reuse = {policy: 'never', candidate: null, applied: false};
const attempt = (state, over = {}) => ({attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: 'user', model: 'review', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, results: [], resultText: null, createdAt: 1000, submittedAt: null, finishedAt: null, ...over});
const stepView = (nodeId, nodeType, state, over = {}) => ({stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType, requestId: `req_${nodeId}`, disposition: 'run', dependsOn: [], estimate: {unit: null, amount: null, source: 'review'},
  reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt(state)], ...over});
const imagePlanned = () => stepView('image', 'image.generate', 'planned', {dependsOn: ['stp_gate'], estimate, attempts: [attempt('planned', {attemptId: 'att_image', provider: 'fal', model: 'fal-test-model'})]});
const runView = (state, steps, over = {}) => ({schema: 'imggen2.run/1', runId: 'run_1', requestId: 'form_review', sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state,
  createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-1', provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour at dusk'}}, summary: null, unchanged: [], spendCap: null, steps, ...over});
const waiting = () => runView('awaiting_user', [stepView('gate', 'review.gate', 'awaiting_user'), imagePlanned()]);
const subject = {key: 'run_1:stp_gate', runId: 'run_1', requestId: 'form_review', stepId: 'stp_gate', attemptId: 'att_awaiting_user', source: 'create', prompt: 'a harbour at dusk', restarted: false};
const RESPOND = '/api/runs/run_1/steps/stp_gate/respond';

/** The store as the answer needs it, and a fake server that reports the run as waiting and records the answers it is sent. */
function setup(f, served = waiting) {
  const store = f.runtime.useAppStore, toasts = [], posted = [];
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null, reviews: [subject], responding: []});
  store.setState({locale: 'en', refreshTemplateHolds: async () => {}, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }});
  f.route('GET', '/api/runs', () => Response.json({runs: [served()]}));
  f.route('POST', RESPOND, (request) => {
    posted.push(request.body);
    return Response.json({decision: request.body.decision === 'approve' ? 'approved' : 'rejected', run: runView('running', [stepView('gate', 'review.gate', 'succeeded'), imagePlanned()]), live: true});
  });
  return {store, toasts, posted};
}
const respond = (f, decision, ask, context) => f.track(f.runtime.respondToReviewImpl(subject, decision, f.runtime.useAppStore.getState, ask, context));
const respondingNow = (f) => f.runtime.useFormRunStore.getState().responding;

test('pressing continue twice asks once and posts the answer once; the buttons stay off until the server has answered', async () => {
  await withJobTrackingUi(async (f) => {
    const {posted} = setup(f);
    const asked = [], gate = f.defer();
    const ask = (model) => { asked.push(model); return gate.promise; };
    const first = respond(f, 'approve', ask);
    const second = respond(f, 'approve', ask);
    await second;
    for (let i = 0; i < 20 && asked.length === 0; i++) await setImmediate();
    assert.equal(asked.length, 1, 'the question is open once');
    assert.equal(asked[0].variant, 'review');
    assert.equal(asked[0].decision, 'approve');
    assert.deepEqual(asked[0].plan.rows.map((row) => row.label), ['Image'], 'what is left of the run, from the ledger as it is now');
    assert.equal(asked[0].plan.totals.credits, 5);
    assert.deepEqual(respondingNow(f), [subject.key], 'both answers are off while the question is open');
    assert.equal(posted.length, 0, 'nothing is posted before the user says yes');
    gate.resolve(true);
    await first;
    assert.deepEqual(posted, [{decision: 'approve'}], 'one POST');
    assert.deepEqual(respondingNow(f), [], 'answered: the buttons are back to what the ledger says');
    const state = f.runtime.useFormRunStore.getState();
    assert.deepEqual(state.reviews, [], 'the run no longer waits');
  });
});

test('a no, an Escape or a click outside posts nothing and frees the buttons', async () => {
  await withJobTrackingUi(async (f) => {
    const {posted} = setup(f);
    await respond(f, 'approve', async () => false);
    await respond(f, 'reject', async () => false);
    assert.equal(posted.length, 0);
    assert.deepEqual(respondingNow(f), []);
    assert.deepEqual(f.runtime.useFormRunStore.getState().reviews, [subject], 'the run still waits');
  });
});

test('stop asks without reading the run and posts a reject once; the bar then follows the run the server sent back', async () => {
  await withJobTrackingUi(async (f) => {
    const {posted, toasts} = setup(f);
    f.runtime.useFormRunStore.setState({run: waiting()});
    const asked = [];
    await Promise.all([respond(f, 'reject', async (model) => { asked.push(model); return true; }), respond(f, 'reject', async (model) => { asked.push(model); return true; })]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].plan, null, 'stopping shows no cost');
    assert.deepEqual(posted, [{decision: 'reject'}]);
    assert.equal(f.runtime.useFormRunStore.getState().run.steps[0].state, 'succeeded', 'the bar shows what the answer made of the run');
    assert.deepEqual(toasts, [], 'success is shown by the state, not by a toast');
  });
});

test('a step that is no longer waiting when the question would open is said so, and nothing is asked or posted', async () => {
  await withJobTrackingUi(async (f) => {
    const {posted, toasts} = setup(f, () => runView('running', [stepView('gate', 'review.gate', 'succeeded'), imagePlanned()]));
    let asked = 0;
    await respond(f, 'approve', async () => { asked += 1; return true; });
    assert.equal(asked, 0);
    assert.equal(posted.length, 0);
    assert.deepEqual(toasts, [{message: 'This review has already been answered', error: true}]);
    assert.deepEqual(respondingNow(f), []);
  });
});

test('an answer the server refuses because someone else answered first is said so and is not sent again', async () => {
  await withJobTrackingUi(async (f) => {
    const {toasts} = setup(f);
    let sent = 0;
    f.route('POST', RESPOND, () => { sent += 1; return Response.json({error: {code: 'STEP_NOT_AWAITING_USER', message: 'This step is not waiting for a decision'}}, {status: 409}); });
    await respond(f, 'approve', async () => true);
    assert.equal(sent, 1);
    assert.deepEqual(toasts, [{message: 'This review has already been answered', error: true}]);
    assert.deepEqual(respondingNow(f), []);
  });
});

test('a failure to record the answer says so and frees the buttons for another try', async () => {
  await withJobTrackingUi(async (f) => {
    const {toasts} = setup(f);
    f.route('POST', RESPOND, () => Response.json({error: {code: 'STEP_RESPOND_FAILED', message: 'The answer could not be recorded'}}, {status: 500}));
    await respond(f, 'approve', async () => true);
    assert.deepEqual(toasts, [{message: 'The answer could not be recorded. Try again', error: true}]);
    assert.deepEqual(respondingNow(f), []);
  });
});

test('a review whose wait a restart cut off has no answer to give: pressing does nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {posted} = setup(f);
    let asked = 0;
    await f.track(f.runtime.respondToReviewImpl({...subject, restarted: true}, 'approve', f.runtime.useAppStore.getState, async () => { asked += 1; return true; }));
    assert.equal(asked, 0);
    assert.equal(posted.length, 0);
  });
});

test('with a balance that does not cover what is left the question is built blocked, so its continue button is off (the balance is injected)', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f);
    const asked = [];
    const credits = (available) => ({available, nextExpiry: null, plan: {active: true, everGranted: true, nextGrantAt: null}});
    await respond(f, 'approve', async (model) => { asked.push(model); return false; }, {signedIn: true, balance: credits(3)});
    await respond(f, 'approve', async (model) => { asked.push(model); return false; }, {signedIn: true, balance: credits(9)});
    assert.equal(asked[0].plan.blocked, 'insufficientCredits');
    assert.equal(asked[1].plan.blocked, null);
    assert.deepEqual(asked[1].plan.balance, {have: 9, after: 4});
  });
});

test('a run found waiting is listed for the sheet and followed on the bar, which keeps following until it is answered', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    store.setState({inFlight: [], activeGenerations: 0, startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem() {}});
    const imageStep = (state) => stepView('image', 'image.generate', state, {dependsOn: ['stp_gate'], estimate, attempts: [attempt(state, {attemptId: 'att_image', provider: 'fal', model: 'fal-test-model'})]});
    let current = null;
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      const id = url.searchParams.get('requestId');
      if (id) return Response.json({runs: [current]});
      return Response.json({runs: (url.searchParams.get('state') ?? '').split(',').includes(current.state) ? [current] : []});
    });
    // The follower takes over only a run with the form's image step, so the planned step is given the form's node id.
    current = runView('awaiting_user', [stepView('gate', 'review.gate', 'awaiting_user'), {...imageStep('planned'), nodeId: 'image'}]);
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const [listed] = f.runtime.useFormRunStore.getState().reviews;
    assert.equal(listed.stepId, 'stp_gate', 'the sheet and the rail count it');
    for (let i = 0; i < 30 && f.runtime.useFormRunStore.getState().run === null; i++) { await setImmediate(); }
    assert.equal(f.runtime.useFormRunStore.getState().run?.state, 'awaiting_user', 'the bar shows the run waiting');
    const finished = runView('succeeded', [stepView('gate', 'review.gate', 'succeeded'), {...imageStep('succeeded'), nodeId: 'image'}]);
    current = finished;
    for (let i = 0; i < 60 && f.runtime.useFormRunStore.getState().run?.state !== 'succeeded'; i++) {
      await setImmediate();
      for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id);
    }
    assert.equal(f.runtime.useFormRunStore.getState().run?.state, 'succeeded', 'it followed the run past the wait');
  });
});

test('a run that is followed and reaches its review step is listed for the sheet and the rail by the poll alone, and leaves the list when it moves on', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    store.setState({inFlight: [], activeGenerations: 0, startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem() {}});
    const imageStep = (state) => ({...stepView('image', 'image.generate', state, {dependsOn: ['stp_gate'], estimate, attempts: [attempt(state, {attemptId: 'att_image', provider: 'fal', model: 'fal-test-model'})]}), nodeId: 'image'});
    let current = runView('running', [stepView('gate', 'review.gate', 'planned'), imageStep('planned')]);
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      if (url.searchParams.get('requestId')) return Response.json({runs: [current]});
      return Response.json({runs: (url.searchParams.get('state') ?? '').split(',').includes(current.state) ? [current] : []});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    const reviews = () => f.runtime.useFormRunStore.getState().reviews;
    const tick = async (until) => {
      for (let i = 0; i < 60 && !until(); i++) {
        await setImmediate();
        for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id);
      }
    };
    await tick(() => f.runtime.useFormRunStore.getState().run !== null);
    assert.deepEqual(reviews(), [], 'a run that is only running waits for nothing');
    current = waiting();
    current = {...current, steps: [current.steps[0], imageStep('planned')]};
    await tick(() => reviews().length > 0);
    assert.deepEqual(reviews().map((entry) => entry.key), ['run_1:stp_gate'], 'the poll found it at the gate: no refresh was needed');
    current = runView('succeeded', [stepView('gate', 'review.gate', 'succeeded'), imageStep('succeeded')]);
    await tick(() => reviews().length === 0);
    assert.deepEqual(reviews(), [], 'answered elsewhere: the entry is gone');
  });
});

const restartedRun = (over = {}) => runView('failed', [stepView('gate', 'review.gate', 'canceled', {attempts: [attempt('canceled', {reasonCode: 'ENGINE_RESTARTED_WHILE_AWAITING_USER'})]}), stepView('image', 'image.generate', 'failed')], over);

test('after the app is opened again, the run the restart canceled is put on the empty step bar once, and not again after it is put away', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    const old = restartedRun({runId: 'run_old', requestId: 'form_old', updatedAt: f.now() - 3 * 60 * 60_000});
    const fresh = restartedRun({runId: 'run_new', requestId: 'form_new', updatedAt: f.now() - 5_000});
    f.route('GET', '/api/runs', (request) => {
      const states = (new URL(request.url).searchParams.get('state') ?? '').split(',');
      return Response.json({runs: states.includes('failed') ? [old, fresh] : []});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run?.runId, 'run_new', 'the notice is for the restart that just happened, not for an old canceled run');
    assert.deepEqual(f.runtime.useFormRunStore.getState().reviews, [], 'it has nothing to answer, so no list counts it');
    f.runtime.dismissEndedRun();
    assert.equal(f.runtime.useFormRunStore.getState().run, null);
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run, null, 'a run the user put away does not come back');
  });
});

/** The create form's values as the store keeps them, so the route of the form can be read (count 2 sends the classic request). */
const formState = (over = {}) => ({uiMode: 'classic', prompt: 'a harbour', insertedPrompts: [], provider: 'oauth', imageModel: 'gpt-6-luna', imageToolModel: null, quality: 'low', format: 'png', moderation: 'low',
  reasoningEffort: 'low', webSearchEnabled: false, promptMode: 'auto', count: 1, multimode: false, storyboardActive: false, providerUrlReference: null, referenceImages: [], trayItems: [], selectedElementIds: [],
  videoModelSelected: false, getResolvedSize() { return '1024x1024'; }, ...over});
const failedOnly = (runs) => (request) => Response.json({runs: (new URL(request.url).searchParams.get('state') ?? '').split(',').includes('failed') ? runs : []});

test('a restart notice the bar drops because a classic request starts is as good as put away: it does not come back', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    let generated = 0;
    store.setState({...formState({count: 2}), async runGenerate() { generated += 1; }});
    f.route('GET', '/api/runs', failedOnly([restartedRun({runId: 'run_gone_a', requestId: 'form_gone_a', updatedAt: f.now() - 5_000})]));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run?.runId, 'run_gone_a', 'the notice is on the empty bar');
    await f.track(f.runtime.runCreateImpl(undefined, store.setState, store.getState));
    assert.equal(generated, 1, 'the classic request started');
    assert.equal(f.runtime.useFormRunStore.getState().run, null, 'the bar let go of the notice');
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run, null, 'a later read does not put it back');
  });
});

test('a restart notice a new template run pushes off the bar does not come back after that run is over and put away', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    store.setState({inFlight: [], activeGenerations: 0, startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem() {}});
    const cut = restartedRun({runId: 'run_gone_b', requestId: 'form_gone_b', updatedAt: f.now() - 5_000});
    let current = null;
    f.route('GET', '/api/runs', (request) => {
      const url = new URL(request.url);
      if (url.searchParams.get('requestId')) return Response.json({runs: [current]});
      const states = (url.searchParams.get('state') ?? '').split(',');
      return Response.json({runs: [...(states.includes('failed') ? [cut] : []), ...(current && states.includes(current.state) ? [current] : [])]});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run?.runId, 'run_gone_b');
    const image = (state) => stepView('image', 'image.generate', state, {dependsOn: ['stp_gate'], estimate, attempts: [attempt(state, {attemptId: 'att_image', provider: 'fal', model: 'fal-test-model'})]});
    current = runView('running', [stepView('gate', 'review.gate', 'planned'), image('planned')], {runId: 'run_two', requestId: 'form_two'});
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    current = runView('succeeded', [stepView('gate', 'review.gate', 'succeeded'), image('succeeded')], {runId: 'run_two', requestId: 'form_two'});
    for (let i = 0; i < 60 && f.runtime.useFormRunStore.getState().run?.state !== 'succeeded'; i++) {
      await setImmediate();
      for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id);
    }
    assert.equal(f.runtime.useFormRunStore.getState().run?.runId, 'run_two', 'the new run took the bar');
    f.runtime.dismissEndedRun();
    current = null;
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run, null, 'the notice it replaced is not brought back');
  });
});

test('a graph run whose review wait a restart cut off is not put on the form\'s step bar: the form cannot plan it again', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.useFormRunStore.setState({reviews: []});
    f.route('GET', '/api/runs', failedOnly([restartedRun({runId: 'run_graph', requestId: 'req_graph', source: 'graph', updatedAt: f.now() - 5_000})]));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run, null);
    f.route('GET', '/api/runs', failedOnly([restartedRun({runId: 'run_graph', requestId: 'req_graph', source: 'graph', updatedAt: f.now() - 5_000}), restartedRun({runId: 'run_form', requestId: 'form_c', updatedAt: f.now() - 9_000})]));
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    assert.equal(f.runtime.useFormRunStore.getState().run?.runId, 'run_form', 'the newer graph run is passed over for the form\'s own');
  });
});

test('a step answered elsewhere leaves the list and the bar shows the run as it is now, not the wait it remembers; the buttons do not come back for it', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, posted} = setup(f, () => runView('running', [stepView('gate', 'review.gate', 'succeeded'), imagePlanned()]));
    let refreshed = 0;
    store.setState({async refreshTemplateHolds() { refreshed += 1; }});
    f.runtime.useFormRunStore.setState({run: waiting()});
    await respond(f, 'approve', async () => true);
    assert.deepEqual(toasts, [{message: 'This review has already been answered', error: true}]);
    assert.deepEqual(f.runtime.useFormRunStore.getState().reviews, [], 'the row is gone, so there is nothing to press for the same toast again');
    assert.equal(f.runtime.useFormRunStore.getState().run?.state, 'running', 'the bar shows the ledger\'s run');
    assert.equal(refreshed, 1, 'the lists are read again, as for the other way a step is found answered');
    assert.equal(posted.length, 0);
  });
});
