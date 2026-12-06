import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {build, stop} from 'esbuild';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * What the result actions put on screen (P5b S10), rendered to markup with the real stores and the fixture's globals: the
 * restore table with its ticked, same and not-restored parts, the question that hands a request back to the form, "generate anew"
 * with its settings, the action row, and the step bar's way to put an ended run away. Nothing is sent: rendering runs no effect.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const ENTRY = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore.ts";
  import { useRestoreStore } from "./ui/src/store/settingsRestore.ts";
  import { useFormRunStore } from "./ui/src/store/formRunState.ts";
  import { SettingsRestoreDialog } from "./ui/src/components/restore/SettingsRestoreDialog.tsx";
  import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
  import { ResultActionRow } from "./ui/src/components/result/ResultActionRow.tsx";
  import { RunStepsBar } from "./ui/src/components/form/RunStepsBar.tsx";
  import { ReferenceTray } from "./ui/src/components/composer/ReferenceTray.tsx";
  import { ResultChainOverlay, RESULT_ACTION_IDS } from "./ui/src/components/result/ResultChainOverlay.tsx";
  import { ResultModalActions } from "./ui/src/components/result/ResultModalActions.tsx";
  import { t } from "./ui/src/i18n";
  // Server rendering reads a store's initial state, so a test sets that.
  export const locale = (value) => Object.assign(useAppStore.getInitialState(), { locale: value });
  export const dialog = (pending) => { Object.assign(useRestoreStore.getInitialState(), { pending }); return renderToStaticMarkup(createElement(SettingsRestoreDialog)); };
  export const confirm = (model) => renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {} }));
  export const actions = (groups) => renderToStaticMarkup(createElement(ResultActionRow, { groups, run: async () => {}, moreLabel: "More" }));
  export const steps = (run, onDismiss) => { Object.assign(useFormRunStore.getInitialState(), { run }); return renderToStaticMarkup(createElement(RunStepsBar, { onDismiss })); };
  export const overlay = (item, props = {}) => { Object.assign(useAppStore.getInitialState(), { classicHolds: [] }); return renderToStaticMarkup(createElement(ResultChainOverlay, { item, ...props })); };
  export const modalActions = (item) => { Object.assign(useAppStore.getInitialState(), { classicHolds: [] }); return renderToStaticMarkup(createElement(ResultModalActions, { item, onClose() {} })); };
  export const onlyResultActions = RESULT_ACTION_IDS;
  export const tray = (items, onOpenOrigin) => renderToStaticMarkup(createElement(ReferenceTray, { items, limit: 5, onRemove() {}, onAdd() {}, onOpenOrigin }));
`;
let bundle;
async function load() {
  bundle ??= (async () => {
    try {
      const result = await build({
        stdin: {resolveDir: root, loader: 'tsx', contents: ENTRY}, bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', logLevel: 'silent', loader: {'.css': 'empty'},
        nodePaths: [fileURLToPath(new URL('../ui/node_modules', import.meta.url))],
        define: {'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', 'process.env.NODE_ENV': '"production"'},
      });
      return result.outputFiles[0].text;
    } finally { await stop(); }
  })();
  // Loaded again for each test, so a test starts from the stores' initial state. The build is the same.
  const dir = mkdtempSync(join(tmpdir(), 'imggen2-render-'));
  try {
    const file = join(dir, 'module.cjs');
    writeFileSync(file, await bundle);
    return createRequire(import.meta.url)(file);
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const item = {image: '/generated/a.png', url: '/generated/a.png', filename: 'a.png', prompt: 'p', requestId: 'form_1'};
const row = (id, label, over = {}) => ({id, label, current: 'now', recorded: 'then', same: false, checked: true, billing: null, ...over});

test('the restore table ticks what differs, marks what is the same, lists what is not restored and why, and says when a model uses credits', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const pending = {item, source: {kind: 'run', bindings: {}, template: 'basic-image@1', workflowHash: 'wf', unresolved: []}, model: {
      rows: [row('prompt', 'Prompt'), row('quality', 'Quality', {same: true, checked: false, recorded: 'high'}), row('model', 'Model', {billing: 'credits'}), row('references', 'References', {checked: false})],
      skipped: [{id: 'references', label: 'References', detail: '1 image(s)', reason: 'uploadDigestOnly'}, {id: 'model', label: 'Model', detail: 'fal · nano', reason: 'unavailableLane'}],
      resultReferences: [], usesCredits: true}};
    const html = view.dialog(pending);
    assert.match(html, /role="dialog"/);
    assert.match(text(html), /Restore settings · from the run record/);
    assert.match(html, /<input id="restore-prompt" type="checkbox" checked=""/, 'what differs is ticked');
    assert.doesNotMatch(html, /id="restore-references"[^>]*checked=""/, 'references are never ticked');
    assert.doesNotMatch(html, /id="restore-quality"/, 'the same value has no box');
    assert.match(text(html), /Quality high same|Quality now same/);
    assert.match(html, /data-billing="credits"/, 'the model row carries its billing chip');
    assert.match(text(html), /This setup uses credits/);
    assert.match(text(html), /Not restored References 1 image\(s\) — uploaded images must be attached again/);
    assert.match(text(html), /Model fal · nano — cannot be used on the path that is connected now/);
    // The same table in the user's language.
    view.locale('ko');
    assert.match(text(view.dialog(pending)), /설정 복원 · 실행 기록에서/);
    assert.match(text(view.dialog(pending)), /복원하지 않는 항목/);
    assert.match(text(view.dialog(pending)), /이 설정은 크레딧을 씁니다/);
    const metadata = view.dialog({...pending, source: {...pending.source, kind: 'metadata'}});
    assert.match(text(metadata), /이미지에 담긴 설정에서\(일부\)/);
    assert.equal(view.dialog(null), '', 'nothing pending, nothing on screen');
  });
});

test('"generate anew" lists the settings it will send, and the question about uploaded images lists the values the form will get', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const settings = [{label: 'Prompt', value: 'with a picture'}, {label: 'References', value: '1 image(s)'}];
    const anew = view.confirm({variant: 'anew', prompt: 'with a picture', attemptIds: ['att_1'], count: 1, provider: 'oauth', model: 'gpt-6-luna', createdAt: null, settings});
    assert.match(text(anew), /Settings to send Prompt with a picture References 1 image\(s\)/);
    assert.match(anew, /<details class="run-plan__details" open="">/, 'unfolded, so the user sees what is being asked for');
    const noSettings = view.confirm({variant: 'anew', prompt: 'p', attemptIds: ['att_1'], count: 1, provider: 'oauth', model: 'gpt-6-luna', createdAt: null});
    assert.doesNotMatch(noSettings, /run-plan__details/, 'a request whose body is unknown shows no empty table');
    const notice = view.confirm({variant: 'notice', kind: 'reattach', count: 2, prompt: 'with a picture', settings});
    assert.match(text(notice), /Attach the references again 2 uploaded reference image\(s\) must be attached again/);
    assert.match(text(notice), /Cancel Attach on the form/);
    assert.match(notice, /data-modal-initial-focus[^>]*>[\s\S]*?Cancel/, 'focus starts on cancel');
    const replace = view.confirm({variant: 'notice', kind: 'replaceDraft', count: 1, prompt: '', settings: []});
    assert.match(text(replace), /Start from this result .* replaced by this result&#x27;s\. Cancel Replace/);
  });
});

const shown = (id, label, over = {}) => ({id, icon: 'sparkles', label, available: true, reason: null, busy: false, ...over});

test('the action row leads with vary and edit, then save, then one more menu; what cannot run now stays in the row, disabled, with its reason', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const groups = {
      primary: [shown('vary', 'Vary'), shown('edit', 'Edit', {available: false, reason: 'Works on images only'})],
      secondary: [shown('save', 'Save to device')],
      more: [shown('rerun', 'Run again with the same settings')],
    };
    const html = view.actions(groups);
    const words = text(html);
    assert.ok(words.indexOf('Vary') >= 0 && words.indexOf('Vary') < words.indexOf('Edit') && words.indexOf('Edit') < words.indexOf('Save to device'), 'vary, edit, then save');
    assert.equal((html.match(/<button/g) ?? []).length, 4, 'three buttons and the one menu');
    assert.match(html, /aria-label="More"/, 'one menu for the rest');
    assert.match(html, /aria-disabled="true"[\s\S]*?Edit|Edit[\s\S]*?aria-disabled="true"/, 'a button that cannot run says so');
    assert.doesNotMatch(html, /Run again with the same settings/, 'the menu keeps its items out of the page until it is opened');
    assert.equal(view.actions({primary: [], secondary: [], more: []}).includes('aria-label="More"'), false, 'no menu when there is nothing in it');
  });
});

const attempt = (state) => ({attemptId: 'a', number: 1, state, supersedes: null, provider: 'oauth', model: 'm', renderer: null, providerTaskId: null, stage: null, reasonCode: null, reason: null, requestHash: 'h', reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: 2, finishedAt: 3});
const imageStep = (state, attemptState) => ({stepId: 'image', ordinal: 0, nodeId: 'image', nodeType: 'image.generate', requestId: 'q', disposition: 'run', dependsOn: [], estimate: {unit: 'images', amount: 1, source: 't'}, reasonCode: null, reason: null, state, inputHash: 'i',
  reuse: {policy: 'if-same-input', candidate: null, applied: false}, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt(attemptState)]});
const runOf = (step) => ({schema: 'imggen2.run/1', runId: 'r', requestId: 'q', state: 'running', steps: [step], provenance: {workflowHash: 'w', template: {id: 'basic-image', version: 1}, bindings: {mpwEnabled: false}}});

test('the step bar offers to put away a run that has ended, never one that is going', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const ended = runOf(imageStep('succeeded', 'succeeded'));
    assert.match(view.steps(ended, () => {}), /<button type="button" class="run-steps__dismiss"[^>]*aria-label="Close the step display"/);
    assert.doesNotMatch(view.steps(ended), /run-steps__dismiss/, 'without a handler there is nothing to press');
    assert.doesNotMatch(view.steps(runOf(imageStep('submitting', 'submitting')), () => {}), /run-steps__dismiss/);
  });
});

test('a reference taken from a result says so and can open the original', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const attachment = (name) => ({kind: 'attachment', tokenId: name, tag: `Image_${name}`, insertedAt: 1, source: {dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png', origin: name === 'r' ? 'result' : 'file', ...(name === 'r' ? {resultFilename: 'harbour.png'} : {})}});
    const html = view.tray([attachment('f'), attachment('r')], () => {});
    assert.equal((html.match(/composer__tray-origin/g) ?? []).length, 1, 'only the reference taken from a result has the badge');
    assert.match(html, /<button type="button" class="composer__tray-origin" title="Open the original result" aria-label="From result: Open the original result">From result<\/button>/, 'the name says what the button does, and contains the words on it');
    assert.match(html, /role="listitem" title="harbour\.png" aria-label="@Image_r, 2\/5, harbour\.png"/, 'the slot is named by the file it came from');
    assert.match(html, /role="listitem" aria-label="@Image_f, 1\/5"/, 'a file with no name keeps the plain name');
    assert.doesNotMatch(view.tray([attachment('r')]), /<button type="button" class="composer__tray-origin"/, 'without a way to open it the badge is only a label');
  });
});

test('the result actions are also on the small surfaces: the dictionary decides what each result gets, in its order, and an action that cannot run is not drawn', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const names = (html) => [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]).filter((name) => name !== 'Quick actions');
    assert.deepEqual(names(view.overlay(item)), ['Vary', 'Edit', 'Save to device'], 'a tile shows the dictionary\'s minimum: vary, edit, save');
    assert.deepEqual(names(view.overlay(item, {only: view.onlyResultActions})), ['Vary', 'Edit', 'Save to device']);
    assert.deepEqual(names(view.overlay(item, {only: ['edit']})), ['Edit']);
    assert.match(view.overlay(item, {className: 'history-strip__chain', only: view.onlyResultActions}), /<div class="history-strip__chain" role="group"/);
    // A clip cannot be edited, so its row has no edit button, rather than one that fails.
    assert.deepEqual(names(view.overlay({image: '/generated/x.mp4', url: '/generated/x.mp4', filename: 'x.mp4', mediaType: 'video'})), ['Vary', 'Save to device']);
    assert.equal(view.overlay({image: '/generated/x.png'}, {only: ['info']}), '', 'an action nothing can run here is not drawn, so no empty group');
  });
});

test('the details dialog\'s foot draws the dictionary\'s restore and add-reference actions, enabled, with the dictionary\'s words; a clip has no foot', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const words = JSON.parse(readFileSync(join(root, 'ui/src/i18n/en.json'), 'utf8')).result.action;
    const buttons = [...view.modalActions(item).matchAll(/<button\b[^>]*>.*?<\/button>/g)].map((m) => m[0]);
    assert.equal(buttons.length, 2);
    assert.deepEqual(buttons.map(text), [words.restore, words.addReference]);
    for (const button of buttons) assert.doesNotMatch(button, /disabled/);
    assert.equal(view.modalActions({image: '/generated/x.mp4', url: '/generated/x.mp4', filename: 'x.mp4', mediaType: 'video'}), '');
  });
});

test('the restore table carries the column names on its cells, so a narrow screen can show each part as a small card', async () => {
  await withJobTrackingUi(async () => {
    const view = await load();
    view.locale('en');
    const pending = {item, source: {kind: 'run', bindings: {}, template: 'basic-image@1', workflowHash: 'wf', unresolved: []}, model: {rows: [row('prompt', 'Prompt')], skipped: [], resultReferences: [], usesCredits: false}};
    const html = view.dialog(pending);
    assert.match(html, /<td class="restore-table__current" data-label="Now">now<\/td>/);
    assert.match(html, /<td class="restore-table__recorded" data-label="Recorded">then/);
  });
});
