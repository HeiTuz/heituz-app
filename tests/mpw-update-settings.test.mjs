import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { uiStandIn } from './_uiStandIn.mjs';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

/**
 * Settings > MPW: the automatic update switch and the line about which MPW release the app works with
 * (ui/src/components/settings/MpwUpdateRows.tsx). The rows are rendered from the status the server answers; the hook
 * that reads it is replaced by a fixture, so no request is made here. The hook itself runs in mpw-bundle-hook.test.mjs.
 */

const requireUi = createRequire(new URL('../ui/package.json', import.meta.url));
const React = requireUi('react'), renderer = requireUi('react-dom/server');
const bundled = await build({ stdin: { contents: `export * from './ui/src/components/settings/MpwUpdateRows.tsx';
export * from './ui/src/lib/mpwBundle.ts';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  external: ['react', 'react/jsx-runtime', 'react-dom'], logLevel: 'silent',
  plugins: [uiStandIn(), { name: 'update-rows-fixture', setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)i18n$/ }, () => ({ path: 'i18n', namespace: 'update-fixture' }));
    builder.onResolve({ filter: /\/hooks\/useMpwBundle$/ }, () => ({ path: 'model', namespace: 'update-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'update-fixture' }, args => ({ contents: args.path === 'i18n'
      ? 'export const useI18n=()=>({locale:"en",t:(key,vars)=>vars?key+JSON.stringify(vars):key});'
      : 'export const useMpwBundle=()=>__fixture.model;', loader: 'js' }));
  } }],
});
stop();

const SHIPPED = { version: '3.4.2', origin: 'bundled' }, FETCHED = { version: '3.4.3', origin: 'updated' };
const status = (patch = {}) => ({
  active: SHIPPED, bundled: { version: '3.4.2' }, pending: null, downloaded: false, next: SHIPPED, lastCheck: null,
  autoUpdate: { running: true, setting: true, source: 'default' }, keysReady: true, ...patch,
});
const waiting = { pending: { version: '3.4.3' }, downloaded: true, next: FETCHED, lastCheck: { at: '2026-11-10T09:00:00.000Z', outcome: 'staged' } };
const downloaded = { active: FETCHED, downloaded: true, next: FETCHED };
const switchedOff = { running: true, setting: false, source: 'file' };
/** A downloaded release in use after it was given up: updates off, nothing held any more, the shipped release next. */
const givenUp = { active: FETCHED, downloaded: false, next: SHIPPED, autoUpdate: switchedOff };

/** The rows over a model: `desktop` is whether the app can restart its server for the page. */
function fixture(bundle, { desktop = true, ...model } = {}) {
  const calls = [];
  const state = { bundle, readFailed: false, saveFailed: false, reverted: false, guest: false, restartFailed: false,
    setAutoUpdate: async enabled => { calls.push(['setAutoUpdate', enabled]); }, revert: async () => { calls.push(['revert']); },
    restart: desktop ? async () => { calls.push(['restart']); } : null, ...model };
  // Hooks that work outside a render, for walking the element tree and calling a control's handler.
  const hooks = []; let cursor = 0;
  const flatReact = { ...React,
    useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], next => { hooks[i] = next; }]; },
    useRef(initial) { const i = cursor++; return hooks[i] ??= { current: initial }; },
    useEffect() {}, useCallback: callback => callback,
  };
  const load = react => {
    const module = { exports: {} };
    runInNewContext(bundled.outputFiles[0].text, { module, exports: module.exports, __fixture: { model: state },
      require: name => name === 'react' ? react : requireUi(name), fetch: () => assert.fail('the rows make no request of their own') }, { timeout: 2000 });
    return module.exports;
  };
  return { calls, lib: load(React),
    html: () => renderer.renderToStaticMarkup(React.createElement(load(React).MpwUpdateRows)),
    tree: () => { cursor = 0; return expand(load(flatReact).MpwUpdateRows()); } };
}
/** Every element of a tree, with function components called in place. */
function expand(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (typeof node.type === 'function') return [node, ...expand(node.type(node.props))];
  return [node, ...expand(node.props?.children)];
}
const buttons = html => [...html.matchAll(/<button type="button" class="settings-btn"[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
const toggle = html => html.match(/<button[^>]*role="switch"[^>]*>/)[0];

test('the shipped release alone: the switch is on, the line names the release twice over and nothing is offered', () => {
  const html = fixture(status()).html();
  assert.match(toggle(html), /aria-checked="true"/); assert.doesNotMatch(toggle(html), /disabled/);
  assert.match(html, /mpw\.update\.privacy/, 'what switching it on sends out is said beside the switch');
  assert.match(html, /mpw\.update\.status\.active\{&quot;version&quot;:&quot;3\.4\.2&quot;,&quot;origin&quot;:&quot;mpw\.update\.origin\.bundled&quot;\}/);
  assert.match(html, /mpw\.update\.status\.bundled\{&quot;version&quot;:&quot;3\.4\.2&quot;\}/);
  assert.match(html, /mpw\.update\.status\.neverChecked/);
  assert.doesNotMatch(html, /mpw\.update\.status\.(?:pending|next|notChecking)|mpw\.update\.noKeys|mpw\.update\.envLocked|mpw\.update\.nextStart|mpw\.update\.restartLater|mpw\.update\.revertHint/);
  assert.deepEqual(buttons(html), []);
});

test('a release that waits: the desktop app offers to restart and apply it, and the way back', () => {
  const html = fixture(status(waiting)).html();
  assert.match(html, /mpw\.update\.status\.pending\{&quot;version&quot;:&quot;3\.4\.3&quot;\}/);
  assert.match(html, /mpw\.update\.status\.lastCheck\{&quot;time&quot;:&quot;[^&]+&quot;,&quot;result&quot;:&quot;mpw\.update\.result\.staged&quot;\}/);
  assert.deepEqual(buttons(html), ['mpw.update.restart', 'mpw.update.revert']);
  assert.match(html, /mpw\.update\.revertHint/, 'the way back says it applies from the next start');
  assert.doesNotMatch(html, /mpw\.update\.restartLater|mpw\.update\.status\.next/, 'the waiting release is named once');
});

test('a release that waits, in a browser or on a phone: no restart button, and a line that starting the app again applies it', () => {
  const html = fixture(status(waiting), { desktop: false }).html();
  assert.deepEqual(buttons(html), ['mpw.update.revert']);
  assert.match(html, /mpw\.update\.restartLater<\/span> <span>mpw\.update\.revertHint/, 'two sentences, apart');
});

test('a server another program started: the app cannot restart it, so no button and a line that says whose restart applies it', () => {
  const html = fixture(status(waiting), { desktop: false, guest: true }).html();
  assert.deepEqual(buttons(html), ['mpw.update.revert']);
  assert.match(html, /mpw\.update\.restartGuest/);
  assert.doesNotMatch(html, /mpw\.update\.restartLater/);
  assert.doesNotMatch(fixture(status(), { desktop: false, guest: true }).html(), /mpw\.update\.restartGuest/, 'nothing to say while a restart would change nothing');
});

test('a restart that did not happen says so beside the release, not as a setting that was not saved', () => {
  const html = fixture(status(waiting), { restartFailed: true }).html();
  assert.match(html, /<span role="alert">mpw\.update\.restartFailed<\/span>/);
  assert.doesNotMatch(html, /mpw\.update\.saveFailed/);
  assert.deepEqual(buttons(html), ['mpw.update.restart', 'mpw.update.revert'], 'it can be asked again');
});

test('a downloaded release in use: named as downloaded, with the way back and nothing to restart for', () => {
  const html = fixture(status({ ...downloaded, lastCheck: { at: '2026-11-10T09:00:00.000Z', outcome: 'current' } })).html();
  assert.match(html, /&quot;origin&quot;:&quot;mpw\.update\.origin\.updated&quot;/);
  assert.match(html, /mpw\.update\.status\.bundled\{&quot;version&quot;:&quot;3\.4\.2&quot;\}/);
  assert.match(html, /&quot;result&quot;:&quot;mpw\.update\.result\.current&quot;/);
  assert.deepEqual(buttons(html), ['mpw.update.revert']);
  assert.doesNotMatch(html, /mpw\.update\.restartLater/);
});

test('switched off: the switch shows off and nothing else is offered or explained', () => {
  const html = fixture(status({ autoUpdate: { running: false, setting: false, source: 'default' } })).html();
  assert.match(toggle(html), /aria-checked="false"/);
  assert.deepEqual(buttons(html), []);
  assert.doesNotMatch(html, /mpw\.update\.nextStart|mpw\.update\.noKeys|mpw\.update\.restartLater/);
});

test('a server that started with updates off read no check: the line says it is not checking, never that none was ever made', () => {
  for (const autoUpdate of [{ running: false, setting: false, source: 'default' }, { running: false, setting: true, source: 'file' }]) {
    const html = fixture(status({ autoUpdate, next: autoUpdate.setting ? null : SHIPPED })).html();
    assert.match(html, /mpw\.update\.status\.notChecking/);
    assert.doesNotMatch(html, /mpw\.update\.status\.neverChecked|mpw\.update\.status\.lastCheck/);
  }
});

test('a switch changed since the server started says it applies from the next start', () => {
  for (const patch of [{ autoUpdate: { running: false, setting: true, source: 'file' }, next: null }, { autoUpdate: switchedOff }]) {
    const html = fixture(status(patch)).html();
    assert.match(html, /mpw\.update\.nextStart/);
    assert.deepEqual(buttons(html), [], 'which release the next start takes does not change, or is not known here');
  }
});

test('a build without a release key says beside the switch that nothing is fetched', () => {
  const html = fixture(status({ keysReady: false })).html();
  assert.match(html, /mpw\.update\.noKeys/);
  assert.match(toggle(html), /aria-checked="true"/, 'the switch still shows what is saved');
  assert.doesNotMatch(toggle(html), /disabled/);
});

test('a setting fixed by the environment cannot be switched or gone back from, and says why', () => {
  const later = { pending: { version: '3.4.4' }, next: { version: '3.4.4', origin: 'updated' } };
  const html = fixture(status({ ...downloaded, ...later, autoUpdate: { running: true, setting: true, source: 'env' } })).html();
  assert.match(toggle(html), /disabled=""/);
  assert.match(html, /mpw\.update\.envLocked/);
  assert.deepEqual(buttons(html), ['mpw.update.restart'], 'a waiting release can still be applied');
  assert.doesNotMatch(html, /mpw\.update\.revertHint/);
});

test('after going back: one sentence says so, nothing is left to go back from, and the desktop app offers the restart', () => {
  const desktop = fixture(status(givenUp), { reverted: true }).html();
  assert.match(desktop, /<span role="status">mpw\.update\.reverted<\/span>/);
  assert.deepEqual(buttons(desktop), ['mpw.update.restart']);
  assert.match(desktop, /mpw\.update\.status\.next\{&quot;version&quot;:&quot;3\.4\.2&quot;,&quot;origin&quot;:&quot;mpw\.update\.origin\.bundled&quot;\}/);
  const phone = fixture(status(givenUp), { desktop: false, reverted: true }).html();
  assert.deepEqual(buttons(phone), []);
  // What the sentence says already (the next start, the shipped release) is not said again before it.
  for (const html of [desktop, phone]) assert.doesNotMatch(html, /mpw\.update\.revertHint|mpw\.update\.restartLater/);
  // The same once the page is opened again: no sentence about a revert, and elsewhere than the desktop app the line about starting again.
  assert.deepEqual(buttons(fixture(status(givenUp)).html()), ['mpw.update.restart']);
  assert.match(fixture(status(givenUp), { desktop: false }).html(), /mpw\.update\.restartLater/);
});

test('a revert that could not drop the releases still says it went through, without the notice of what it would do', () => {
  const html = fixture(status({ ...downloaded, next: SHIPPED, autoUpdate: switchedOff }), { reverted: true }).html();
  assert.match(html, /<span role="status">mpw\.update\.reverted<\/span>/);
  assert.doesNotMatch(html, /mpw\.update\.revertHint/);
  assert.deepEqual(buttons(html), ['mpw.update.restart', 'mpw.update.revert'], 'there is still something to drop');
});

test('switched on again after going back: the line and the restart say the next start takes the shipped release', () => {
  const again = status({ ...givenUp, autoUpdate: { running: true, setting: true, source: 'file' } });
  const html = fixture(again).html();
  assert.match(toggle(html), /aria-checked="true"/);
  assert.match(html, /&quot;origin&quot;:&quot;mpw\.update\.origin\.updated&quot;/, 'this run still works with the downloaded one');
  assert.match(html, /mpw\.update\.status\.next\{&quot;version&quot;:&quot;3\.4\.2&quot;,&quot;origin&quot;:&quot;mpw\.update\.origin\.bundled&quot;\}/);
  assert.deepEqual(buttons(html), ['mpw.update.restart']);
  assert.match(fixture(again, { desktop: false }).html(), /mpw\.update\.restartLater/);
  assert.notEqual(html, fixture(status(downloaded)).html(), 'not the page of a downloaded release that stays');
});

test('before the server has answered nothing is shown; a failed read and a failed change each say so', () => {
  assert.equal(fixture(null).html(), '');
  assert.match(fixture(null, { readFailed: true }).html(), /<span role="alert">mpw\.update\.readFailed<\/span>/);
  assert.match(fixture(status(), { saveFailed: true }).html(), /<span role="alert">mpw\.update\.saveFailed<\/span>/);
});

test('the switch saves the other value, and each button asks for its own change once', () => {
  const f = fixture(status(waiting)), tree = f.tree();
  tree.find(node => node.props?.role === 'switch').props.onClick();
  assert.deepEqual(f.calls, [['setAutoUpdate', false]]);
  const click = label => tree.find(node => node.type === 'button' && node.props.children === label).props.onClick();
  click('mpw.update.restart'); click('mpw.update.revert');
  assert.deepEqual(f.calls.slice(1), [['restart'], ['revert']]);
});

test('how a check ended is told three ways, and a channel behind this install is no failure', () => {
  const { mpwCheckResult } = fixture(status()).lib;
  assert.deepEqual(['staged', 'current', 'not-modified', 'version-older', 'channel-network', 'payload-sha', 'storage', 'error'].map(mpwCheckResult),
    ['staged', 'current', 'current', 'current', 'failed', 'failed', 'failed', 'failed']);
});

test('a restart is said to apply only when the next start would work with another release', () => {
  const { mpwRestartApplies, mpwRevertOffered, mpwNextStartShown } = fixture(status()).lib;
  assert.equal(mpwRestartApplies(status()), false);
  assert.equal(mpwRestartApplies(status(waiting)), true);
  assert.equal(mpwRestartApplies(status({ ...waiting, next: SHIPPED, autoUpdate: switchedOff })), false, 'a waiting release is not taken by a start with updates off');
  assert.equal(mpwRestartApplies(status({ ...downloaded, next: SHIPPED, autoUpdate: switchedOff })), true, 'the next start goes back to the shipped release');
  assert.equal(mpwRestartApplies(status(downloaded)), false);
  assert.equal(mpwRestartApplies(status({ ...downloaded, next: { version: '3.4.3', origin: 'bundled' } })), true, 'the same version from the other place is another release');
  assert.equal(mpwRestartApplies(status({ next: null, autoUpdate: { running: false, setting: true, source: 'file' } })), false, 'a server that cannot tell claims nothing');
  // The part about the next start is for a start that goes elsewhere than to the release already named as waiting.
  assert.deepEqual([status(), status(waiting), status(downloaded), status(givenUp)].map(mpwNextStartShown), [false, false, false, true]);
  // Going back is offered for what the saved state holds, not for what this run happens to work with.
  assert.deepEqual([status(), status(waiting), status(downloaded), status(givenUp)].map(mpwRevertOffered), [false, true, true, false]);
  assert.equal(mpwRevertOffered(status({ ...waiting, autoUpdate: { running: true, setting: true, source: 'env' } })), false);
});

test('the rows sit in the MPW settings, and their words come from the dictionaries', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('ui/src/components/settings/MpwSettings.tsx'), /<MpwUpdateRows \/>/);
  for (const path of ['ui/src/components/settings/MpwUpdateRows.tsx', 'ui/src/hooks/useMpwBundle.ts', 'ui/src/lib/mpwBundle.ts']) {
    assert.doesNotMatch(read(path), /[ㄱ-ㆎ가-힣一-鿿]/, `${path} holds no Korean or Chinese text`);
  }
  const leaves = (value, prefix = '') => Object.entries(value).flatMap(([key, item]) => typeof item === 'object' ? leaves(item, `${prefix}${key}.`) : [`${prefix}${key}`]);
  const dictionaries = ['en', 'ko', 'zh-Hans', 'zh-Hant'].map(locale => JSON.parse(read(`ui/src/i18n/${locale}.json`)).mpw.update);
  for (const dictionary of dictionaries) {
    assert.deepEqual(leaves(dictionary).sort(), leaves(dictionaries[0]).sort());
    for (const key of leaves(dictionary)) assert.ok(key.split('.').reduce((value, part) => value[part], dictionary).trim(), `${key} is not empty`);
  }
});
