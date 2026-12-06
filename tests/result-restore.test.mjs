import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {buildRestoreModel, keysOfParts} from '../ui/src/lib/restoreModel.ts';

/**
 * "Restore settings", "add as reference" and the result action registry (P5b S10). The table is built from where the result came
 * from (the run's own bindings first), only the form's values change when it is applied, and nothing is ever submitted.
 * The real store runs against a fake server; nothing reaches a provider.
 */
const t = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key);
const SHA = 'b'.repeat(64);
const source = (bindings, unresolved = []) => ({kind: 'run', bindings, template: 'basic-image@1', workflowHash: 'wf', unresolved});
const model = (src, over = {}) => buildRestoreModel(t, {
  source: src, current: {prompt: '', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high'},
  isApplicable: (key, value) => !(key === 'model' && value === 'gpt-9') && !(key === 'quality' && value === 'ultra'),
  laneSelectable: (provider) => provider !== 'fal', billingOf: () => null, ...over});
const rowOf = (m, id) => m.rows.find((row) => row.id === id);

test('the table lists what differs ticked, what is the same without a box, and the references never ticked', () => {
  const m = model(source({prompt: 'a harbour at dusk', provider: 'oauth', model: 'gpt-6-luna', size: '1536x1024', quality: 'high', references: [{result: SHA}]}));
  assert.deepEqual(m.rows.map((row) => [row.id, row.same, row.checked]), [
    ['prompt', false, true], ['model', true, false], ['size', false, true], ['quality', true, false], ['references', false, false]]);
  assert.equal(rowOf(m, 'prompt').recorded, 'a harbour at dusk');
  assert.deepEqual(m.resultReferences, [SHA]);
  assert.deepEqual([...keysOfParts(['model', 'size'])].sort(), ['imageToolModel', 'model', 'provider', 'size']);
});

test('a prompt is shown clipped, but the part that is applied is the whole run record', () => {
  const long = 'x'.repeat(100);
  const src = source({prompt: long});
  assert.equal(rowOf(model(src), 'prompt').recorded.length, 43);
  assert.equal(src.bindings.prompt, long);
});

test('the parts that cannot be restored are listed with the reason, never applied by guess', () => {
  const m = model(source({provider: 'fal', model: 'nano-banana-2', quality: 'ultra', size: '1536x1024'}, [{sha256: SHA, bytes: 9}, {sha256: 'c'.repeat(64), bytes: 3}]));
  assert.deepEqual(m.skipped.map((part) => [part.id, part.reason]), [['model', 'unavailableLane'], ['quality', 'unknownValue'], ['references', 'uploadDigestOnly']]);
  assert.equal(m.skipped.at(-1).detail, 'form.value.images:{"n":2}');
  assert.equal(rowOf(m, 'model'), undefined, 'a skipped part is not a row');
  const unknown = model(source({provider: 'oauth', model: 'gpt-9'}));
  assert.deepEqual(unknown.skipped.map((part) => [part.id, part.reason]), [['model', 'unknownModel']]);
});

test('a model that is paid in credits is marked on its row and in the model, so the dialog can say so', () => {
  const m = model(source({provider: 'oauth', model: 'gpt-6-sol'}), {billingOf: () => 'credits'});
  assert.equal(rowOf(m, 'model').billing, 'credits');
  assert.equal(m.usesCredits, true);
  assert.equal(model(source({provider: 'oauth', model: 'gpt-6-sol'}), {billingOf: () => 'subscription'}).usesCredits, false);
});

const POST_PATHS = ['/api/runs', '/api/generate', '/api/mpw/prepare'];
const submissions = (f) => f.requests.filter((r) => r.method === 'POST' && POST_PATHS.some((path) => new URL(r.url).pathname === path));
const origin = (bindings, over = {}) => ({filename: 'harbour.png', source: 'sidecar', runId: 'run_1', workflowHash: 'wf', template: 'basic-image@1', bindings, unresolvedReferences: [], ...over});
const REFINED = 'REFINED-PROMPT-SENTINEL: a harbour at dusk, 35mm, golden hour';
const item = {image: '/generated/harbour.png', url: '/generated/harbour.png', filename: 'harbour.png', prompt: REFINED, userPrompt: REFINED, actualPrompt: REFINED, requestId: 'form_1', provider: 'oauth', model: 'gpt-6-luna', size: '1024x1024', quality: 'high'};

function setup(f, over = {}) {
  const store = f.runtime.useAppStore, toasts = [];
  globalThis.window.history = {replaceState() {}};
  store.setState({locale: 'en', uiMode: 'home', prompt: 'something else', provider: 'oauth', imageModel: 'gpt-6-luna', quality: 'high', trayItems: [], modelCapabilities: null,
    showToast(message, error) { toasts.push({message, error: Boolean(error)}); }, ...over});
  f.runtime.useRestoreStore.setState({pending: null});
  return {store, toasts};
}

test('restoring a template run reads the user\'s own prompt from the run record, not the text MPW refined; applying changes the form and sends nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json(origin({prompt: 'a harbour at dusk', mpwEnabled: true, mpwEngine: 'codex', provider: 'oauth', model: 'gpt-6-luna', size: '1536x1024', quality: 'low'})));
    assert.equal(await f.runtime.openSettingsRestore(item), true);
    const pending = f.runtime.useRestoreStore.getState().pending;
    assert.equal(pending.source.kind, 'run');
    assert.equal(rowOf(pending.model, 'prompt').recorded, 'a harbour at dusk');
    assert.doesNotMatch(JSON.stringify(pending.model), /REFINED-PROMPT-SENTINEL/, 'the refined text is nowhere in the table');
    const sizeBefore = store.getState().sizePreset;
    await f.track(f.runtime.applySettingsRestore(new Set(['prompt', 'quality'])));
    assert.equal(store.getState().prompt, 'a harbour at dusk');
    assert.equal(store.getState().quality, 'low');
    assert.equal(store.getState().sizePreset, sizeBefore, 'the size was not ticked, so it was not applied');
    assert.equal(store.getState().uiMode, 'classic', 'the form is opened');
    assert.equal(f.runtime.useRestoreStore.getState().pending, null);
    assert.equal(submissions(f).length, 0, 'restoring never submits, never prepares an MPW prompt, never reserves a credit');
    assert.match(toasts.at(-1).message, /^Restored 2 setting\(s\) · 0 skipped$/);
  });
});

test('a result without a bindings record falls back to its run, then to what the result itself carries', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f);
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json({error: {code: 'RESULT_NOT_FOUND', message: 'none'}}, {status: 404}));
    f.route('GET', '/api/runs', (request) => {
      const id = new URL(request.url).searchParams.get('requestId');
      return Response.json({runs: id ? [{runId: 'run_1', requestId: id, provenance: {workflowHash: 'wf', template: {id: 'basic-image', version: 1}, bindings: {prompt: 'from the run record', references: [{sha256: SHA, bytes: 4}]}}, steps: []}] : []});
    });
    const run = await f.runtime.resolveRestoreSource(item);
    assert.deepEqual([run.kind, run.template, run.bindings.prompt, run.unresolved.map((ref) => ref.sha256)], ['run', 'basic-image@1', 'from the run record', [SHA]]);
    f.route('GET', '/api/runs', () => Response.json({runs: []}));
    const metadata = await f.runtime.resolveRestoreSource(item);
    assert.equal(metadata.kind, 'metadata');
    assert.equal(metadata.bindings.prompt, REFINED, 'a result with no run record can only offer the prompt it carries');
    assert.equal(await f.runtime.resolveRestoreSource({image: '/generated/none.png'}), null);
  });
});

test('"add as reference" keeps the references the tray holds, marks the new one as taken from the result, and refuses when the tray is full', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  class Reader { result = null; onload = null; readAsDataURL(blob) { void blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); } }
  Object.defineProperty(globalThis, 'FileReader', {configurable: true, value: Reader});
  t.after(() => (previous ? Object.defineProperty(globalThis, 'FileReader', previous) : Reflect.deleteProperty(globalThis, 'FileReader')));
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    store.getState().addReferenceDataUrl('data:image/png;base64,cHJldmlvdXM=');
    f.route('GET', '/generated/harbour.png', () => new Response('full original', {headers: {'Content-Type': 'image/png'}}));
    assert.equal(await f.runtime.addResultReference(item), 'added');
    const tray = store.getState().trayItems;
    assert.equal(tray.length, 2);
    assert.equal(tray[0].source.dataUrl, 'data:image/png;base64,cHJldmlvdXM=', 'the earlier reference is untouched');
    assert.deepEqual([tray[1].source.origin, tray[1].source.resultFilename], ['result', 'harbour.png']);
    assert.equal(toasts.at(-1).error, false);
    // Over the limit: refused before anything is read, and the tray is as it was.
    const requests = f.requests.length;
    store.setState({activeReferenceLimit: () => 2});
    assert.equal(await f.runtime.addResultReference(item), 'full');
    assert.equal(store.getState().trayItems.length, 2);
    assert.equal(f.requests.length, requests, 'a full tray reads nothing');
    assert.equal(toasts.at(-1).error, true);
  });
});

test('a result whose request is in doubt is recognised as held (the dictionary then offers no run again)', async () => {
  await withJobTrackingUi(async (f) => {
    const held = (requestId) => ({hold: {requestId}, context: {}});
    assert.equal(f.runtime.isHeldResult({requestId: 'form_1'}, [], [held('form_1')]), true);
    assert.equal(f.runtime.isHeldResult({requestId: 'req-7.2'}, [{requestId: 'req-7.0'}], []), true, 'a batch image is the request\'s');
    assert.equal(f.runtime.isHeldResult({requestId: 'form_2'}, [], [held('form_1')]), false);
    assert.equal(f.runtime.isHeldResult({requestId: null}, [], [held('form_1')]), false);
  });
});

test('"restore settings" on a model paid in credits says so in the table, and still submits nothing', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f, {modelCapabilities: [{lane: 'oauth', model: 'gpt-6-sol', renderer: null, kind: 'image', billing: 'credits', supportsReconcile: false, supportsCancel: false,
      operations: {generate: true, edit: false, mask: false, streaming: false}, referenceLimits: {image: 5, edit: 5, video: 0}, outputSize: 'unverified', options: {fields: [], sizeContract: 'unverified-output'},
      controls: {ratios: null, tiers: null, qualities: ['low', 'medium', 'high'], seed: false, formats: ['png', 'jpeg', 'webp'], mask: 'none', referenceLimits: {image: 5, edit: 5, video: 0}, promptMaxChars: 32000, advanced: []}}]});
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json(origin({prompt: 'p', provider: 'oauth', model: 'gpt-6-sol'})));
    await f.runtime.openSettingsRestore(item);
    const pending = f.runtime.useRestoreStore.getState().pending;
    assert.equal(pending.model.usesCredits, true);
    assert.equal(rowOf(pending.model, 'model').billing, 'credits');
    assert.equal(submissions(f).length, 0);
    assert.equal(store.getState().imageModel, 'gpt-6-luna', 'opening the table changes nothing');
  });
});

test('after restoring, the prompt is asked to take the focus: the request waits for a prompt that is not on screen yet and is answered by the one that is', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    f.runtime.usePromptFocusRequest.setState({pending: false});
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json(origin({prompt: 'a harbour at dusk', provider: 'oauth', model: 'gpt-6-luna'})));
    await f.runtime.openSettingsRestore(item);
    await f.track(f.runtime.applySettingsRestore(new Set(['prompt'])));
    assert.equal(store.getState().uiMode, 'classic');
    assert.equal(f.runtime.usePromptFocusRequest.getState().pending, true, 'the form is not mounted yet, so the request is kept');
    f.runtime.answerPromptFocus(null);
    assert.equal(f.runtime.usePromptFocusRequest.getState().pending, true, 'no field on screen: still waiting');
    const calls = [];
    f.runtime.answerPromptFocus({value: 'a harbour at dusk', focus: () => calls.push('focus'), setSelectionRange: (from, to) => calls.push(`caret ${from}-${to}`)});
    assert.deepEqual(calls, ['focus', 'caret 17-17'], 'the field takes the focus with the cursor after its text');
    assert.equal(f.runtime.usePromptFocusRequest.getState().pending, false);
    f.runtime.answerPromptFocus({value: 'x', focus: () => calls.push('again'), setSelectionRange() {}});
    assert.equal(calls.includes('again'), false, 'a request is answered once');
  });
});

test('starting from a result asks first only when there is a draft to lose', async () => {
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f, {prompt: ''});
    const asked = [];
    const detach = f.runtime.attachConfirmHost();
    const unsubscribe = f.runtime.subscribeConfirm(() => {
      const model = f.runtime.currentConfirm();
      if (model) { asked.push(model); f.runtime.settleConfirm(false); }
    });
    try {
      assert.equal(await f.runtime.confirmReplaceDraft(item), true, 'nothing written: nothing to ask');
      assert.deepEqual(asked, []);
      store.setState({prompt: 'something I am writing'});
      assert.equal(await f.runtime.confirmReplaceDraft(item), false, 'the user said no');
      assert.deepEqual(asked.map((model) => [model.variant, model.kind]), [['notice', 'replaceDraft']]);
    } finally { unsubscribe(); detach(); }
  });
});

test('a result dragged into the composer takes the road of "add as reference": the room is checked, the chip says where it came from, and the tags go in the prompt only when it was added', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  class Reader { result = null; onload = null; readAsDataURL(blob) { void blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); } }
  Object.defineProperty(globalThis, 'FileReader', {configurable: true, value: Reader});
  t.after(() => (previous ? Object.defineProperty(globalThis, 'FileReader', previous) : Reflect.deleteProperty(globalThis, 'FileReader')));
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f, {prompt: ''});
    f.route('GET', '/generated/harbour.png', () => new Response('full original', {headers: {'Content-Type': 'image/png'}}));
    const tagged = [];
    const insertTags = (known, caret) => { tagged.push([known.size, caret]); return 1; };
    const dragged = {image: '/generated/harbour.png', url: '/generated/harbour.png', filename: 'harbour.png'};
    await f.runtime.attachDroppedResult(dragged, 4, insertTags);
    assert.deepEqual(tagged, [[0, 4]]);
    const [chip] = store.getState().trayItems;
    assert.deepEqual([chip.source.origin, chip.source.resultFilename], ['result', 'harbour.png'], 'the badge and the way back to the result');
    store.setState({activeReferenceLimit: () => 1});
    const requests = f.requests.length;
    await f.runtime.attachDroppedResult(dragged, 9, insertTags);
    assert.equal(store.getState().trayItems.length, 1, 'the limit holds for a drag as for the button');
    assert.deepEqual(tagged, [[0, 4]], 'nothing was added, so no tag');
    assert.equal(f.requests.length, requests);
    assert.equal(toasts.at(-1).error, true);
  });
});

const byShaRoute = (f, hits) => f.route('GET', `/api/results/by-sha/${SHA}`, () => Response.json(hits.value
  ? {filename: 'ref.png', url: '/generated/ref.png', sha256: SHA} : {error: {code: 'RESULT_NOT_FOUND', message: 'none'}}, {status: hits.value ? 200 : 404}));

test('a reference result the library no longer holds is listed as gone when the table opens, and is not offered', async () => {
  await withJobTrackingUi(async (f) => {
    setup(f);
    byShaRoute(f, {value: false});
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json(origin({prompt: 'a harbour at dusk', references: [{result: SHA}]})));
    await f.runtime.openSettingsRestore(item);
    const pending = f.runtime.useRestoreStore.getState().pending;
    assert.equal(rowOf(pending.model, 'references'), undefined, 'nothing to tick');
    assert.deepEqual(pending.model.resultReferences, []);
    assert.deepEqual(pending.model.skipped.map((part) => [part.id, part.reason]), [['references', 'referenceGone']]);
  });
});

test('restoring references that turn out to be gone leaves the references the user has: nothing is cleared for nothing', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  class Reader { result = null; onload = null; readAsDataURL(blob) { void blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); } }
  Object.defineProperty(globalThis, 'FileReader', {configurable: true, value: Reader});
  t.after(() => (previous ? Object.defineProperty(globalThis, 'FileReader', previous) : Reflect.deleteProperty(globalThis, 'FileReader')));
  await withJobTrackingUi(async (f) => {
    const {store, toasts} = setup(f);
    const hits = {value: true};
    byShaRoute(f, hits);
    f.route('GET', '/generated/ref.png', () => new Response('ref', {headers: {'Content-Type': 'image/png'}}));
    f.route('GET', '/api/results/harbour.png/bindings', () => Response.json(origin({prompt: 'a harbour at dusk', references: [{result: SHA}]})));
    store.getState().addReferenceDataUrl('data:image/png;base64,bXlyZWY=');
    await f.runtime.openSettingsRestore(item);
    const trayBefore = store.getState().trayItems;
    hits.value = false; // trashed between opening the table and applying it
    await f.track(f.runtime.applySettingsRestore(new Set(['references'])));
    assert.equal(store.getState().trayItems, trayBefore, 'the tray is the very one it was');
    assert.equal(store.getState().trayItems.length, 1);
    assert.match(toasts.at(-1).message, /^Restored 0 setting\(s\) · 1 skipped$/);
  });
});

test('restoring references when the draft changed while they loaded changes nothing', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  class Reader { result = null; onload = null; readAsDataURL(blob) { void blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); } }
  Object.defineProperty(globalThis, 'FileReader', {configurable: true, value: Reader});
  t.after(() => (previous ? Object.defineProperty(globalThis, 'FileReader', previous) : Reflect.deleteProperty(globalThis, 'FileReader')));
  await withJobTrackingUi(async (f) => {
    const {store} = setup(f);
    byShaRoute(f, {value: true});
    f.route('GET', '/generated/ref.png', async () => { store.setState({prompt: 'typed while the reference loaded'}); return new Response('ref', {headers: {'Content-Type': 'image/png'}}); });
    store.getState().addReferenceDataUrl('data:image/png;base64,bXlyZWY=');
    const trayBefore = store.getState().trayItems;
    const outcome = await f.track(f.runtime.restoreResultReferences([SHA]));
    assert.equal(outcome.added, 0);
    assert.equal(outcome.changed, true);
    assert.equal(store.getState().trayItems, trayBefore);
    assert.equal(store.getState().prompt, 'typed while the reference loaded', 'the user\'s text is theirs');
  });
});
