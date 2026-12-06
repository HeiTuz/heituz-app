import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * "Generate anew" over a request made with a credits model (P5b S10b). The question says who pays (a billing chip and
 * `form.creditsHint`), and the send goes through the plan: the plan dialog shows the quote, and only the confirmed plan is
 * started, with its hash and the ceiling the user set. A decline sends nothing, so no credits are reserved without a quote.
 */
const reuse = {policy: 'if-same-input', candidate: null, applied: false};
const lane = {provider: 'fal', model: 'fal-nb2', billing: 'credits'};
const estimate = {unit: 'credits', amount: 12, source: 'fal-price'};
const planOf = (requestId, over = {}) => ({requestId, mode: 'upstream', planHash: 'plan-credits-1', summary: {run: 1, reuse: 0, unchanged: 0, estimate: {byUnit: {credits: 12}, spend: 12, unavailableSteps: 0}}, unchanged: [], spendCap: null,
  steps: [{stepId: 'stp_image', ordinal: 0, nodeType: 'image.generate', nodeId: 'image', requestId, attemptId: null, disposition: 'run', dependsOn: [], inputsFinal: true, inputHash: 'h', estimate, lane, reuse, inputs: []}],
  provenance: {workflowHash: 'wf-credits', template: {id: 'basic-image', version: 1}, bindings: {}}, ...over});
const accountPlanOf = (requestId) => {
  const plan = planOf(requestId, {planHash: 'plan-account-1'});
  return {...plan, summary: {...plan.summary, estimate: null}, steps: [{...plan.steps[0], estimate: null, lane: {provider: 'oauth', model: 'gpt-image', billing: 'account'}}]};
};
const attempt = (over = {}) => ({attemptId: 'att_fal', number: 1, state: 'unknown', supersedes: null, provider: 'fal', model: 'fal-nb2', stage: 'settled', reasonCode: 'NETWORK_FAILED', reason: null, reconcilable: true, result: null, createdAt: 1000, submittedAt: 1001, finishedAt: null, ...over});
const heldRun = () => ({schema: 'imggen2.run/1', runId: 'run_form_fal', requestId: 'form_fal', sessionId: null, graphVersion: null, mode: 'upstream', source: 'template', surface: null, state: 'unknown', createdAt: 1000, updatedAt: 1000, finishedAt: null, planHash: 'plan-credits-1',
  provenance: {workflowHash: 'wf-credits', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'a harbour', provider: 'fal', model: 'fal-nb2'}}, summary: null, unchanged: [], spendCap: null,
  steps: [{stepId: 'stp_image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId: 'form_fal', disposition: 'run', dependsOn: [], estimate, reasonCode: null, reason: null, state: 'unknown', inputHash: 'h', reuse, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt()]}]});
const doneRun = (id) => ({...heldRun(), requestId: id, runId: `run_${id}`, state: 'succeeded', steps: [{...heldRun().steps[0], requestId: id, state: 'succeeded', attempts: [attempt({state: 'succeeded', supersedes: 'att_fal', stage: null, result: {nodeId: 'n_1', filename: 'harbour.png', sha256: 's', bytes: 3}, finishedAt: 5000})]}]});

async function setup(f, {firstPlan = planOf, rejectFirstSend = false} = {}) {
  const store = f.runtime.useAppStore, toasts = [], submits = [], plans = [], ledger = {settled: false};
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  store.setState({locale: 'en', provider: 'oauth', modelCapabilities: [{lane: 'fal', model: 'fal-nb2', renderer: null, billing: 'credits'}],
    activeGenerations: 0, inFlight: [], startInFlightPolling() {}, hydrateHistory() {}, async addGeneratedHistoryItem() {}, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, showErrorCard() {}});
  f.route('GET', '/api/runs', (request) => {
    const id = new URL(request.url).searchParams.get('requestId');
    return Response.json({runs: id ? [doneRun(id)] : ledger.settled ? [] : [heldRun()]});
  });
  f.route('POST', '/api/runs', (request) => {
    if (request.body.dryRun) { plans.push(request.body); return Response.json((plans.length === 1 ? firstPlan : planOf)(request.body.requestId)); }
    submits.push(request.body);
    if (rejectFirstSend && submits.length === 1) {
      return Response.json({error: {code: 'PLAN_CHANGED', message: 'The plan is not the one that was confirmed', details: {}}}, {status: 409});
    }
    return Response.json(planOf(request.body.requestId), {status: 202});
  });
  await f.track(f.runtime.refreshTemplateHoldsImpl(store.setState, store.getState));
  return {store, toasts, submits, plans, ledger};
}
async function drive(f, work) {
  let finished = false;
  void work.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 400 && !finished; i++) { await setImmediate(); for (const [id, timer] of f.timers) if (timer.delay === 1000) await f.runTimer(id); }
  await work;
}

test('the question names the credits and the send asks for the plan: its hash and the ceiling go with the submission', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, submits, plans} = await setup(f);
    const anew = [], priced = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_fal', store.setState, store.getState, async (model) => { anew.push(model); return true; },
      async (model) => { priced.push(model); return {spendCap: 20, dontAsk: false}; })));
    assert.equal(anew[0].billing, 'credits', 'the question says who pays');
    assert.equal(plans.length, 1, 'the plan was asked for first, naming the attempt it replaces');
    assert.equal(plans[0].supersedesAttemptId, 'att_fal');
    assert.equal(priced.length, 1);
    assert.equal(priced[0].blocked, null, 'the attempt in doubt does not hold its own replacement');
    assert.equal(priced[0].needsSpendCap, true);
    assert.equal(submits.length, 1);
    assert.equal(submits[0].expectedPlanHash, 'plan-credits-1');
    assert.equal(submits[0].spendCap, 20);
    assert.equal(submits[0].supersedesAttemptId, 'att_fal');
  });
});

test('declining the quote sends nothing: no credits are reserved without a price the user has seen', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, submits, plans} = await setup(f);
    await f.track(f.runtime.generateTemplateAnewImpl('att_fal', store.setState, store.getState, async () => true, async () => null));
    assert.equal(plans.length, 1);
    assert.equal(submits.length, 0);
  });
});

test('a hold that settles while the quote is open stops the send: a replacement is never reserved for a request that already finished', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, submits, ledger} = await setup(f);
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_fal', store.setState, store.getState, async () => true,
      async () => { ledger.settled = true; return {spendCap: 20, dontAsk: false}; })));
    assert.equal(submits.length, 0, 'nothing is sent for a request the ledger no longer holds');
    assert.ok(toasts.some((toast) => toast.error && /state changed while you were confirming/.test(toast.message)));
  });
});

test('a plan without credits is sent with the hash it was read under and without a ceiling', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, submits} = await setup(f, {firstPlan: accountPlanOf});
    const priced = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_fal', store.setState, store.getState, async () => true, async (model) => { priced.push(model); return null; })));
    assert.equal(priced.length, 0, 'the "generate anew" question was the confirmation for a plan that spends no credits');
    assert.equal(submits.length, 1);
    assert.equal(submits[0].expectedPlanHash, 'plan-account-1');
    assert.equal('spendCap' in submits[0], false);
  });
});

test('a plan that turns into a credits plan between the read and the send is refused and quoted, never reserved unseen', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, submits, plans} = await setup(f, {firstPlan: accountPlanOf, rejectFirstSend: true});
    const priced = [];
    await drive(f, f.track(f.runtime.generateTemplateAnewImpl('att_fal', store.setState, store.getState, async () => true,
      async (model) => { priced.push(model); return {spendCap: 20, dontAsk: false}; })));
    assert.equal(plans.length, 2, 'the plan was read again after the refusal');
    assert.equal(priced.length, 1, 'the new, credits plan went through the plan dialog');
    assert.equal(submits.length, 2);
    assert.equal(submits[0].expectedPlanHash, 'plan-account-1');
    assert.equal(submits[1].expectedPlanHash, 'plan-credits-1');
    assert.equal(submits[1].spendCap, 20);
  });
});
