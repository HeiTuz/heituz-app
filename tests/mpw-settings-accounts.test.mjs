import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { UI_STAND_IN } from './_uiStandIn.mjs';

const requireUi = createRequire(new URL('../ui/package.json', import.meta.url));
const React = requireUi('react'), renderer = requireUi('react-dom/server');
/** Product and development builds are bundled separately; both offer the same three text AI accounts. */
const bundle = dev => build({ stdin: { contents: `export * from './ui/src/components/settings/MpwSettings.tsx';
export * from './ui/src/components/settings/MpwAccountConnections.tsx';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', define: { 'import.meta.env': dev ? '{"DEV":true}' : '{}', 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
  external: ['react', 'react/jsx-runtime', 'react-dom'], logLevel: 'silent',
  plugins: [{ name: 'isolated-settings-state', setup(builder) {
    builder.onResolve({ filter: /\/store\/mpwStore$/ }, () => ({ path: 'store', namespace: 'settings-fixture' }));
    builder.onResolve({ filter: /(?:^|\/)i18n$/ }, () => ({ path: 'i18n', namespace: 'settings-fixture' }));
    builder.onResolve({ filter: /\/hooks\/useOAuthStatus$/ }, () => ({ path: 'oauth', namespace: 'settings-fixture' }));
    builder.onResolve({ filter: /\/hooks\/useAccountViews$/ }, () => ({ path: 'views', namespace: 'settings-fixture' }));
    builder.onResolve({ filter: /\/hooks\/useUserCliStatus$/ }, () => ({ path: 'cli', namespace: 'settings-fixture' }));
    // The (i) is the ui layer's astryx InfoTip, whose own effects would be counted with the account card's: this test is about the card's reads.
    builder.onResolve({ filter: /\/controls\/InfoTip$/ }, () => ({ path: 'tip', namespace: 'settings-fixture' }));
    // The astryx layer is not what this test is about: its buttons and status notes are stood in by plain elements that keep the text and the state.
    builder.onResolve({ filter: /^\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'settings-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'settings-fixture' }, args => ({ contents: args.path === 'store'
      ? 'export const useMpwStore=()=>__fixture.state;'
      : args.path === 'i18n' ? 'export const useI18n=()=>({t:(key,vars)=>vars?key+JSON.stringify(vars):key});'
      : args.path === 'cli' ? 'export const useUserCliStatus=()=>__fixture.state.cli;'
      : args.path === 'views' ? 'export const useAccountViews=()=>__fixture.views;'
      : args.path === 'tip' ? 'import {createElement} from "react"; export const InfoTip=({children,describedById})=>describedById?createElement("span",{id:describedById,hidden:true},children):null;'
      : args.path === 'ui' ? UI_STAND_IN
      : 'export const OAUTH_CHANGED_EVENT="imggen2.oauth-changed";', loader: 'js' }));
  } }],
});
const developmentBuild = await bundle(true), productBuild = await bundle(false);
stop();

/** The account views the card reads (hooks/useAccountViews), from a status per account; the MPW store's own flags are a separate fact. */
const view = (id, status, problem = null) => ({ id, status, problem });
const connectedViews = { chatgpt: view('chatgpt', 'connected'), grok: view('grok', 'connected') };

function fixture(patch = {}, result = developmentBuild, views = connectedViews) {
  const hooks = [], effects = [], changes = [], listeners = new Map(); let cursor = 0, reads = 0;
  const state = { engine: 'codex', models: { codex: 'gpt-served', claude: 'sonnet', grok: 'grok-served' },
    modelOptions: { codex: ['gpt-served'], claude: ['sonnet'], grok: ['grok-served'] },
    connected: { codex: true, claude: false, grok: true }, phase: 'idle', error: null,
    configure(patch) { changes.push(patch); Object.assign(state, patch); return true; },
    cli: { statuses: { claude: { cli: 'claude', state: 'not_logged_in' } }, loading: false, failed: false, recheck: async () => {} },
    refresh: async () => { reads++; }, ...patch };
  const hooksReact = { ...React,
    useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], next => { hooks[i] = next; }]; },
    useRef(initial) { const i = cursor++; return hooks[i] ??= { current: initial }; },
    useEffect(effect) { effects.push(effect); },
    useCallback(callback) { return callback; },
  };
  const module = { exports: {} };
  runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, __fixture: { state, views },
    require: name => name === 'react' ? hooksReact : requireUi(name),
    window: { addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name),
      setTimeout: () => assert.fail('opening settings must not start login polling'), clearTimeout() {} },
    fetch: () => assert.fail('opening settings must not request auth or a model'),
    // The ui layer's astryx modules ask for a frame callback when they load; nothing is drawn here, so none ever comes.
    requestAnimationFrame: () => 0,
    Request, Response, URL, Headers, AbortController }, { timeout: 2000 });
  return { state, changes, effects, listeners, reads: () => reads,
    render: (component = module.exports.MpwSettings) => { cursor = 0; return component(); },
    html: (component = module.exports.MpwSettings) => { cursor = 0; hooks.length = 0; return renderer.renderToStaticMarkup(React.createElement(component)); },
    accounts: module.exports.ImageAccountConnections, prompt: module.exports.PromptAccountConnections };
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function control(tree, id) {
  const node = nodes(tree).find(node => node.props?.id === id);
  return node.type(node.props).props.children;
}

test('actual MPW controls use served aliases, disable disconnected accounts and preserve rejected configuration', () => {
  const f = fixture(), tree = f.render();
  const account = control(tree, 'mpw-account-engine'), model = control(tree, 'mpw-reasoning-model');
  assert.equal(model.props.value, 'gpt-served');
  account.props.onChange({ target: { value: 'claude' } }); assert.equal(f.changes.length, 0);
  account.props.onChange({ target: { value: 'grok' } }); assert.equal(f.state.engine, 'grok');
  const blocked = fixture({ connected: { codex: false, claude: false, grok: false } }).render();
  assert.equal(control(blocked, 'mpw-reasoning-model').props.disabled, true);
  assert.equal(nodes(blocked).find(node => node.props?.className === 'settings-btn').props.disabled, true);
  const rejected = fixture({ configure: () => false }), before = rejected.render();
  nodes(before).find(node => node.props?.className === 'settings-btn').props.onClick();
  assert.ok(!nodes(rejected.render()).some(node => node.props?.children === 'MPW 추론 모델을 저장했습니다.'));
});

test('preparing and stale model state cannot save an unsupported model', () => {
  for (const patch of [{ phase: 'preparing' }, { models: { codex: 'stale', claude: 'sonnet', grok: 'grok-served' } }]) {
    const f = fixture(patch), tree = f.render(), button = nodes(tree).find(node => node.props?.className === 'settings-btn');
    assert.equal(button.props.disabled, true); button.props.onClick(); assert.equal(f.changes.length, 0);
  }
});

test('account component mounts with status reads only and refreshes after the existing official OAuth completion event', async () => {
  const f = fixture(); f.render(f.accounts);
  const cleanups = f.effects.map(effect => effect());
  assert.equal(f.reads(), 1);
  f.listeners.get('imggen2.oauth-changed')(); await Promise.resolve();
  assert.equal(f.reads(), 2); assert.equal(f.changes.length, 0);
  for (const cleanup of cleanups) cleanup?.();
  assert.equal(f.listeners.size, 0);
});

test('the account blocks show the three official account controls, two for the image accounts and Claude Code for polishing, and start no auth when mounted', () => {
  const f = fixture(), html = f.html(f.accounts), prompt = f.html(f.prompt);
  assert.match(html, /<legend>ChatGPT<\/legend>/); assert.match(html, /<legend>Grok<\/legend>/);
  assert.doesNotMatch(html, /Claude Code|mpw\.connect\.claudeStart/, 'Claude Code is not an image account');
  assert.match(html, /mpw\.connect\.refresh/);
  assert.match(prompt, /<legend>Claude Code<\/legend>/); assert.match(prompt, /mpw\.connect\.claudeStart/);
  assert.equal(prompt.match(/data-engine="/g)?.length, 2, 'ChatGPT and Grok are told here in one line each, not connected a second time');
  assert.doesNotMatch(prompt, /<legend>(ChatGPT|Grok)<\/legend>|settings\.account\.action\./);
  assert.doesNotMatch(html + prompt, /Codex · ChatGPT|Grok · xAI/, 'the old names are gone');
  const cleanups = f.effects.map(effect => effect());
  assert.equal(f.reads(), 1); assert.equal(f.changes.length, 0);
  for (const cleanup of cleanups) cleanup?.();
});

test('the MPW settings hold the model choice only: the account connections moved to Account & credits, and the credit note is a dictionary key', () => {
  const f = fixture(), html = f.html();
  assert.match(html, /mpw\.settings\.modelTitle/);
  assert.match(html, /mpw\.accountNote/);
  assert.doesNotMatch(html, /mpw\.connect\.|<h4[^>]*>텍스트 AI 계정 연결|우리 크레딧|구독/, 'no connection controls here, no app-credit or subscription wording');
  assert.equal(f.reads(), 0, 'rendering reads no accounts by itself');
  const workspace = readFileSync(new URL('../ui/src/components/SettingsWorkspace.tsx', import.meta.url), 'utf8');
  const providers = readFileSync(new URL('../ui/src/components/settings/SettingsProvidersRows.tsx', import.meta.url), 'utf8');
  const section = readFileSync(new URL('../ui/src/components/settings/AccountCreditsSection.tsx', import.meta.url), 'utf8');
  assert.ok(providers.includes('<MpwSettings />'), 'the MPW model choice is in the providers rows');
  assert.ok(workspace.indexOf('id="account"') < workspace.indexOf('id="providers"'), 'the account section comes before the providers section, which holds the MPW model choice');
  assert.match(section, /<ImageAccountConnections quota=\{quota\} \/>/); assert.match(section, /<PromptAccountConnections \/>/);
});

test('both builds offer Codex, Claude Code and Grok for MPW', () => {
  for (const build of [productBuild, developmentBuild]) {
    const f = fixture({ connected: { codex: true, claude: true, grok: true } }, build);
    const accounts = f.html(f.accounts);
    assert.match(accounts, /ChatGPT/); assert.match(f.html(f.prompt), /Claude Code/); assert.match(accounts, /Grok/);
    assert.match(f.html(), /<option value="claude"[^>]*>mpw\.accountLabel\.claude<\/option>/);
  }
});

/** The Claude Code card from the state of the user's own CLI and the server's connected flag. */
function claudeCard(cliState, connected = false, cliPatch = {}) {
  const cli = { statuses: { claude: { cli: 'claude', state: cliState, ...cliPatch } }, loading: false, failed: false, recheck: async () => {} };
  const f = fixture({ connected: { codex: true, claude: connected, grok: true }, cli }, productBuild);
  const html = f.html(f.prompt), start = html.indexOf('<legend>Claude Code'), end = html.indexOf('</fieldset>', start);
  return html.slice(start, end);
}

test('Claude Code not installed: says so, points to the install hint and cannot start a sign-in', () => {
  const card = claudeCard('not_installed');
  assert.match(card, /data-state="not_installed"/); assert.match(card, /cli\.state\.not_installed/); assert.match(card, /cli\.hint\.claude\.notInstalled/);
  assert.match(card, /<button[^>]*disabled=""[^>]*>mpw\.connect\.claudeStart/);
});

test('Claude Code installed but logged out: offers the official sign-in', () => {
  const card = claudeCard('not_logged_in');
  assert.match(card, /data-state="not_logged_in"/); assert.match(card, /cli\.hint\.claude\.notLoggedIn/);
  assert.match(card, /<button type="button" class="settings-btn"[^>]*>mpw\.connect\.claudeStart/);
});

test('Claude Code connected: shows the ready state and no sign-in button', () => {
  const card = claudeCard('ready', true, { version: '2.1.300' });
  assert.match(card, /data-state="ready"/); assert.match(card, /settings\.account\.state\.connected/); assert.match(card, /2\.1\.300/);
  assert.doesNotMatch(card, /mpw\.connect\.claudeStart|mpw\.connect\.claudeHelp/);
});

test('a failed Claude Code check is not called "not installed", and the sign-in stays possible', () => {
  const cli = { statuses: null, loading: false, failed: true, recheck: async () => {} };
  const f = fixture({ connected: { codex: true, claude: false, grok: true }, cli }, productBuild);
  const html = f.html(f.prompt);
  assert.match(html, /data-state="unread"/); assert.match(html, /cli\.state\.unread/);
  assert.match(html, /<button type="button" class="settings-btn"[^>]*>mpw\.connect\.claudeStart/);
});

/** One account card per state: the words of the state, why it cannot be used, and only the actions that fit it. */
function cardOf(status, problem, which = 'chatgpt') {
  const views = { chatgpt: view('chatgpt', 'connected'), grok: view('grok', 'connected'), [which]: view(which, status, problem) };
  const f = fixture({}, productBuild, views);
  const html = f.html(f.accounts), legend = which === 'chatgpt' ? '<legend>ChatGPT' : '<legend>Grok';
  const start = html.indexOf(legend), next = html.indexOf('</fieldset>', start);
  return html.slice(start, next);
}

test('a connected account shows its state, can be switched to another account, and can be disconnected', () => {
  const card = cardOf('connected', null);
  assert.match(card, /data-account-state="connected"/); assert.match(card, /settings\.account\.state\.connected/);
  assert.match(card, /settings\.account\.action\.switch/); assert.match(card, /settings\.account\.action\.disconnect/);
  assert.doesNotMatch(card, /settings\.account\.problem\./);
});

test('an account that was never connected offers to connect and nothing to disconnect', () => {
  const card = cardOf('not_connected', 'login_required', 'grok');
  assert.match(card, /settings\.account\.state\.not_connected/); assert.match(card, /settings\.account\.problem\.login_required/);
  assert.match(card, /settings\.account\.action\.connect\{&quot;account&quot;:&quot;Grok&quot;\}/);
  assert.doesNotMatch(card, /settings\.account\.action\.disconnect|settings\.account\.action\.switch/);
});

test('an account whose login ended says so, offers to log in again, and can still be disconnected', () => {
  const card = cardOf('expired', 'expired');
  assert.match(card, /settings\.account\.state\.expired/); assert.match(card, /data-problem="expired"/);
  assert.match(card, /settings\.account\.action\.relogin\{&quot;account&quot;:&quot;ChatGPT&quot;\}/); assert.match(card, /settings\.account\.action\.disconnect/);
});

test('an account the service cannot reach right now is not called disconnected and is not asked to log in again', () => {
  const card = cardOf('unavailable', 'temporary');
  assert.match(card, /settings\.account\.state\.unavailable/); assert.match(card, /settings\.account\.problem\.temporary/);
  assert.doesNotMatch(card, /settings\.account\.state\.(?:expired|not_connected)|settings\.account\.action\.relogin|settings\.account\.action\.disconnect/);
});

test('the card follows the shared account views, not the MPW store: the same views the home screen and the create form read', () => {
  const f = fixture({ connected: { codex: false, claude: false, grok: false } }, productBuild);
  const html = f.html(f.accounts);
  assert.equal(html.match(/data-account-state="connected"/g)?.length, 2, 'both accounts are connected whatever the MPW store says');
});

test('U6e: an account the MPW select cannot take says why, on the row and under the select; a fully connected list says nothing', () => {
  const html = fixture({ connected: { codex: true, claude: false, grok: false } }, productBuild).html();
  assert.match(html, /<option value="grok" disabled="">mpw\.accountLabel\.grok · mpw\.settings\.engineNeedsConnect<\/option>/);
  assert.match(html, /<option value="codex"[^>]*>mpw\.accountLabel\.codex<\/option>/, 'a connected account keeps its plain name');
  assert.match(html, /<p class="settings-row__microcopy">mpw\.settings\.engineDisabledHint<\/p>/);
  const all = fixture({ connected: { codex: true, claude: true, grok: true } }, productBuild).html();
  assert.doesNotMatch(all, /engineNeedsConnect|engineDisabledHint/);
});

test('U6e: the Grok card folds the long progrok note behind a one-line summary', () => {
  const card = cardOf('not_connected', 'login_required', 'grok');
  assert.match(card, /<details class="settings-row__microcopy" data-account-note="grok-session-moved"><summary>settings\.account\.grokMigrationSummary<\/summary><p>settings\.account\.grokMigrationNote<\/p><\/details>/);
  assert.doesNotMatch(card, /<details[^>]*open/, 'folded by default');
});
