import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * A form run that is still going when the window is reloaded (P5b S10, from the S7 residue): the saved in-flight list already holds
 * the request, and the window that picks the run up again from the ledger must take that entry over, not list the request twice
 * (a second entry also leaves the generating count one too high after the run ends). And the step bar lets an ended run go.
 */
const estimate = {unit: 'images', amount: 1, source: 'subscription-image-count'};
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const attempt = (over = {}) => ({attemptId: 'att_x', number: 1, state: 'succeeded', supersedes: null, provider: 'oauth', model: 'gpt-6-luna', stage: null, reasonCode: null, reason: null, reconcilable: false, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: 5000, ...over});
const stepView = (requestId, state, over = {}) => ({stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId, disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state, inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [], ...over});
const runView = (requestId, state, steps) => ({schema: 'imggen2.run/1', runId: `run_${requestId}`, requestId, sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state, createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-1',
  provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour at dusk', provider: 'oauth'}}, summary: null, unchanged: [], spendCap: null, steps});
const working = (id) => runView(id, 'running', [stepView(id, 'submitting', {attempts: [attempt({state: 'submitting', finishedAt: null})]})]);
const done = (id) => runView(id, 'succeeded', [stepView(id, 'succeeded', {attempts: [attempt({result: {nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}})]})]);
const stateOf = (request) => new URL(request.url).searchParams.get('state');

test('after a reload the saved entry of a running form run is taken over: one entry, one count, and none left when it ends', async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore, posted = [];
    f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
    // What the saved list gives the window at start: the entry this window wrote before the reload.
    const saved = {id: 'form_reload', prompt: 'a harbour at dusk', startedAt: 500_000, composerPrompt: '', composerInsertedPrompts: [], kind: 'node', sessionId: null};
    store.setState({locale: 'en', activeGenerations: 1, inFlight: [saved], startInFlightPolling() {}, hydrateHistory() {}, showToast() {}, showErrorCard() {},
      async addGeneratedHistoryItem(item) { posted.push(item); }});
    let finished = false;
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      if (id) return Response.json({runs: [finished ? done(id) : working(id)]});
      return Response.json({runs: finished || stateOf(request) === 'succeeded' ? [] : [working('form_reload')]});
    });
    await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
    for (let i = 0; i < 20; i++) await setImmediate();
    assert.deepEqual(store.getState().inFlight.map((job) => job.id), ['form_reload'], 'one entry for the request, not two');
    assert.equal(store.getState().activeGenerations, 1);
    assert.equal(store.getState().inFlight[0].startedAt, 500_000, 'it keeps the time the request was made');
    finished = true;
    for (let i = 0; i < 200 && store.getState().inFlight.length > 0; i++) { await setImmediate(); for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id); }
    assert.deepEqual(store.getState().inFlight, []);
    assert.equal(store.getState().activeGenerations, 0, 'nothing is left counting');
    assert.equal(posted.length, 1, 'the result was taken into the history once');
  });
});

test('an ended run goes off the step bar when it is put away; a run still going stays', async () => {
  await withJobTrackingUi(async (f) => {
    const shown = f.runtime.useFormRunStore;
    shown.setState({run: done('form_a')});
    f.runtime.dismissEndedRun();
    assert.equal(shown.getState().run, null);
    shown.setState({run: working('form_b')});
    f.runtime.dismissEndedRun();
    assert.equal(shown.getState().run?.requestId, 'form_b', 'a run that is still going is not put away');
  });
});
