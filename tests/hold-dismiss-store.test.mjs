import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * "Remove from the list of things to check", from the store's side: the server is asked what would be covered, the user is asked in the
 * dialog, and what is written is exactly what was shown. Nothing is written without a yes; a set that grew in between writes nothing; and
 * after a yes the classic list, the form's list and the node that was held all read the ledger again.
 */
const member = (attemptId, role = 'named', over = {}) => ({attemptId, role, runId: `run_${attemptId}`, requestId: `req_${attemptId}`, state: 'unknown', stage: null, reconcilable: false,
  reasonCode: 'GROK_UPSTREAM_ERROR', provider: 'grok', model: 'grok-imagine-image-2.0', billing: 'subscription', createdAt: 1000, source: 'direct', surface: 'generate', prompt: 'a harbour', ...over});
const preview = (members, over = {}) => ({dryRun: true, closure: members, busy: [], settled: [], alreadyDismissed: [], otherHoldsOfIntent: 0, ...over});
const heldNode = {id: 'node', type: 'imageNode', position: {x: 0, y: 0},
  data: {clientId: 'node', prompt: 'a harbour', status: 'error', error: 'old', provider: 'grok', model: 'grok-imagine-image-2.0',
    ledgerHold: {requestId: 'req_att_node', runId: 'run_att_node', attemptId: 'att_node', state: 'unknown', stage: null, reasonCode: 'GROK_UPSTREAM_ERROR', reconcilable: false}}};
const dismissedRun = () => ({schema: 'imggen2.run/1', runId: 'run_att_node', requestId: 'req_att_node', sessionId: 's', graphVersion: 1, mode: 'node', source: 'graph', surface: null, state: 'unknown',
  createdAt: 1, updatedAt: 2, finishedAt: null, planHash: 'p', provenance: null, summary: null, unchanged: [], spendCap: null,
  steps: [{stepId: 'stp', ordinal: 0, nodeId: 'node', nodeType: 'image.generate', requestId: 'req_att_node', disposition: 'run', dependsOn: [], estimate: null, reasonCode: null, reason: null, state: 'unknown',
    inputHash: 'h', reuse: {policy: 'never', candidate: null, applied: false}, reusedFromAttemptId: null, resultText: null, clientSnapshot: null,
    attempts: [{attemptId: 'att_node', number: 1, state: 'unknown', supersedes: null, provider: 'grok', model: 'grok-imagine-image-2.0', renderer: null, providerTaskId: null, stage: null,
      reasonCode: 'GROK_UPSTREAM_ERROR', reason: null, requestHash: 'h', reconcilable: false, dismissedAt: 5, billing: 'subscription', result: null, results: [], resultText: null, createdAt: 1, submittedAt: 2, finishedAt: 3}]}]});

async function setup(f, {previewBody = preview([member('att_node')]), writeStatus = 200, writeBody = {decisionId: 'hdd_1', dismissed: ['att_node'], settled: [], alreadyDismissed: []}} = {}) {
  f.runtime.useHoldUndoStore.setState({pending: null});
  const store = f.runtime.useAppStore, toasts = [], writes = [], previews = [], saves = [], ledger = {dismissed: false};
  store.setState({locale: 'en', graphNodes: [heldNode], graphEdges: [], activeSessionId: 's', classicHolds: [], startInFlightPolling() {}, hydrateHistory() {},
    scheduleGraphSave() { saves.push(1); }, showToast(message, error) { toasts.push({message, error: Boolean(error)}); }});
  f.runtime.useFormRunStore.setState({active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null});
  f.route('POST', '/api/runs/holds/dismiss', (request) => {
    if (request.body.dryRun) { previews.push(request.body); return Response.json(previewBody); }
    writes.push(request.body);
    if (writeStatus === 200) ledger.dismissed = true;
    return Response.json(writeStatus === 200 ? writeBody : {error: {code: writeBody.code, message: 'refused', details: {}}}, {status: writeStatus});
  });
  f.route('GET', '/api/runs', (request) => {
    const id = new URL(request.url).searchParams.get('requestId');
    return Response.json({runs: id && ledger.dismissed ? [dismissedRun()] : []});
  });
  f.route('GET', '/api/runs/holds', () => Response.json({holds: ledger.dismissed ? [] : [{...member('att_node'), intentKey: 'gi-1', sessionId: null, reason: null, supersedes: null}]}));
  return {store, toasts, writes, previews, saves, ledger};
}

test('a no writes nothing: the server only answered what it would cover', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, writes, previews, toasts} = await setup(f);
    const asked = [];
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async (model) => { asked.push(model); return false; }));
    assert.equal(previews.length, 1);
    assert.deepEqual(previews[0].attemptIds, ['att_node']);
    assert.equal(writes.length, 0);
    assert.equal(asked.length, 1);
    assert.equal(toasts.length, 0);
    assert.ok(store.getState().graphNodes[0].data.ledgerHold, 'the node is still held');
  });
});

test('the dialog carries what the server would cover and how it is paid; a yes writes exactly that set', async () => {
  await withJobTrackingUi(async (f) => {
    const members = [member('att_node'), member('att_sibling', 'sibling', {reconcilable: true}), member('att_older', 'earlier', {billing: 'credits'})];
    const {store, writes} = await setup(f, {previewBody: preview(members, {busy: [{attemptId: 'att_busy', state: 'accepted', stage: 'resumed'}], otherHoldsOfIntent: 2}),
      writeBody: {decisionId: 'hdd_1', dismissed: ['att_node', 'att_sibling', 'att_older'], settled: [], alreadyDismissed: []}});
    const asked = [];
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'center', store.setState, store.getState, async (model) => { asked.push(model); return true; }, 0));
    const [model] = asked;
    assert.equal(model.variant, 'dismiss');
    assert.deepEqual([model.count, model.requested, model.siblings, model.earlier, model.busy, model.reconcilable, model.otherHolds, model.cost], [3, 1, 1, 1, 1, 1, 2, 'mixed']);
    assert.deepEqual(model.attemptIds, ['att_node', 'att_sibling', 'att_older']);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].attemptIds, ['att_node']);
    assert.deepEqual(writes[0].expectedAttemptIds, ['att_node', 'att_sibling', 'att_older'], 'the write names the set the user was shown');
    assert.equal(writes[0].origin, 'center');
  });
});

test('after a yes the held node reads the ledger again, is free, and the graph is saved; the classic list is read again too', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, saves, toasts, ledger} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    assert.equal(ledger.dismissed, true);
    const node = store.getState().graphNodes[0];
    assert.equal(node.data.ledgerHold, null, 'nothing holds the node');
    assert.equal(node.data.status, 'empty');
    assert.equal(node.data.error, undefined, 'and the old error does not stay');
    assert.ok(saves.length >= 1, 'the graph is saved so a reload does not bring the hold back');
    assert.deepEqual(store.getState().classicHolds, []);
    const undo = f.runtime.useHoldUndoStore.getState().pending;
    assert.deepEqual([undo?.decisionId, undo?.count], ['hdd_1', 1], 'the way back is offered, with how many were removed');
    assert.equal(toasts.length, 0, 'and the toast of the undo says it, not a second message');
  });
});

test('a set that grew since it was shown is refused by the server: the user is told and nothing is reported as removed', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, writes} = await setup(f, {writeStatus: 409, writeBody: {code: 'HOLD_CHANGED'}});
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    assert.equal(writes.length, 1);
    assert.ok(toasts.some((toast) => toast.error && /list changed/.test(toast.message)));
    assert.ok(!toasts.some((toast) => /Removed/.test(toast.message)));
    assert.ok(store.getState().graphNodes[0].data.ledgerHold, 'the hold is still shown: nothing was removed');
  });
});

test('a request that is being worked on is refused with its own words, and an empty cover is not a removal', async () => {
  await withJobTrackingUi(async (f) => {
    const busy = await setup(f, {writeStatus: 409, writeBody: {code: 'HOLD_NOT_UNCERTAIN'}});
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', busy.store.setState, busy.store.getState, async () => true));
    assert.ok(busy.toasts.some((toast) => toast.error && /being checked/.test(toast.message)));
  });
  await withJobTrackingUi(async (f) => {
    const {store, toasts, writes} = await setup(f, {previewBody: preview([], {settled: ['att_node']})});
    let asked = 0;
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => { asked += 1; return true; }));
    assert.deepEqual([asked, writes.length], [0, 0], 'with nothing to remove the user is not asked');
    assert.ok(toasts.some((toast) => /already cleared/.test(toast.message)));
  });
});

test('one decision at a time: pressing again while the question is open does not stack a second one', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, previews} = await setup(f);
    const gate = f.defer();
    let asked = 0;
    const first = f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => { asked += 1; return gate.promise; }));
    for (let i = 0; i < 50 && asked === 0; i++) await new Promise((resolve) => setImmediate(resolve));
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => { asked += 1; return true; }));
    assert.equal(asked, 1);
    assert.equal(previews.length, 1);
    gate.resolve(false);
    await first;
  });
});

test('undo puts the hold back where the ledger holds it again, and says so; a refusal leaves the removal standing and says why', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, ledger} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    assert.equal(store.getState().graphNodes[0].data.ledgerHold, null);
    const restores = [];
    f.route('POST', '/api/runs/holds/restore', (request) => {
      restores.push(request.body);
      ledger.dismissed = false;
      return Response.json({decisionId: 'hdd_1', restored: ['att_node'], holds: ['att_node'], alreadyRestored: false});
    });
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      return Response.json({runs: id ? [{...dismissedRun(), steps: [{...dismissedRun().steps[0], attempts: [{...dismissedRun().steps[0].attempts[0], dismissedAt: null}]}]}] : []});
    });
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.deepEqual(restores, [{decisionId: 'hdd_1'}]);
    assert.equal(store.getState().graphNodes[0].data.ledgerHold?.attemptId, 'att_node', 'the node is held again');
    assert.equal(f.runtime.useHoldUndoStore.getState().pending, null, 'the offer is used up');
    assert.ok(toasts.some((toast) => !toast.error && /Put back/.test(toast.message)));
  });
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    f.route('POST', '/api/runs/holds/restore', () => Response.json({error: {code: 'HOLD_RESTORE_SUPERSEDED', message: 'newer', details: {}}}, {status: 409}));
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.equal(store.getState().graphNodes[0].data.ledgerHold, null, 'the removal stands');
    assert.ok(toasts.some((toast) => toast.error && /Newer work/.test(toast.message)));
  });
});

test('the undo window is a pure function of two times: no timer is waited for', async () => {
  await withJobTrackingUi(async (f) => {
    const {HOLD_UNDO_MS, holdUndoExpired} = f.runtime;
    const pending = {expiresAt: 1000 + HOLD_UNDO_MS};
    assert.equal(holdUndoExpired(pending, 1000 + HOLD_UNDO_MS - 1), false);
    assert.equal(holdUndoExpired(pending, 1000 + HOLD_UNDO_MS), true);
  });
});

test('a request that never reached the server leaves the undo offer standing, so pressing it again is a retry; an answer or an expired window does not', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    const offered = f.runtime.useHoldUndoStore.getState().pending;
    assert.equal(offered?.decisionId, 'hdd_1');
    let calls = 0;
    f.route('POST', '/api/runs/holds/restore', () => {
      calls += 1;
      if (calls === 1) throw new TypeError('network down');
      return Response.json({decisionId: 'hdd_1', restored: ['att_node'], holds: [], alreadyRestored: false});
    });
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.equal(f.runtime.useHoldUndoStore.getState().pending?.decisionId, 'hdd_1', 'the offer is still there');
    assert.ok(toasts.some((toast) => toast.error), 'and the failure was told');
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.equal(calls, 2, 'the second press asked the server again');
    assert.equal(f.runtime.useHoldUndoStore.getState().pending, null, 'used up by the success');
  });
  await withJobTrackingUi(async (f) => {
    const {store} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    f.runtime.useHoldUndoStore.setState({pending: {...f.runtime.useHoldUndoStore.getState().pending, expiresAt: Date.now() - 1}});
    f.route('POST', '/api/runs/holds/restore', () => { throw new TypeError('network down'); });
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.equal(f.runtime.useHoldUndoStore.getState().pending, null, 'the window is over: nothing to retry');
  });
  await withJobTrackingUi(async (f) => {
    const {store} = await setup(f);
    await f.track(f.runtime.dismissHoldsImpl(['att_node'], 'node', store.setState, store.getState, async () => true));
    f.route('POST', '/api/runs/holds/restore', () => Response.json({error: {code: 'HOLD_RESTORE_SUPERSEDED', message: 'newer', details: {}}}, {status: 409}));
    await f.track(f.runtime.undoHoldDismissalImpl(store.setState, store.getState));
    assert.equal(f.runtime.useHoldUndoStore.getState().pending, null, 'an answer is final');
  });
});

test('more attempts than one request may name are refused before anything is asked, and the limit is told', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts, previews, writes} = await setup(f);
    const many = Array.from({length: 201}, (_, i) => `att_${i}`);
    let asked = 0;
    await f.track(f.runtime.dismissHoldsImpl(many, 'center', store.setState, store.getState, async () => { asked += 1; return true; }));
    assert.deepEqual([previews.length, writes.length, asked], [0, 0, 0]);
    assert.equal(toasts.length, 1);
    assert.ok(toasts[0].error && toasts[0].message.includes('200'), 'the limit is in the message');
    const limit = Array.from({length: 200}, (_, i) => `att_${i}`);
    await f.track(f.runtime.dismissHoldsImpl(limit, 'center', store.setState, store.getState, async () => false));
    assert.equal(previews.length, 1, 'exactly the limit goes through to the server');
  });
});
