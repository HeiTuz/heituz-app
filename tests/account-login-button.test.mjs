import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { uiStandIn } from './_uiStandIn.mjs';

/**
 * The login button of the connection card, run as a component with a hook runtime of the test's own: fake timers, a fake server, no
 * clock and no network. It fixes what the user sees while a login waits: the code, then (after the approval is asked about again and
 * again) the end of the wait, whether that is "connected" or the reason it failed.
 */
const requireUi = createRequire(new URL('../ui/package.json', import.meta.url));
const React = requireUi('react');
const bundle = await build({ stdin: { contents: `export { AccountLoginButton } from './ui/src/components/settings/AccountLoginButton.tsx';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', define: { 'import.meta.env': '{}' },
  external: ['react', 'react/jsx-runtime'], logLevel: 'silent',
  plugins: [uiStandIn(), { name: 'stubs', setup(b) {
    b.onResolve({ filter: /(?:^|\/)i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
    b.onResolve({ filter: /\/hooks\/useOAuthStatus$/ }, () => ({ path: 'oauth', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ loader: 'js', contents: args.path === 'i18n'
      ? 'export const useI18n=()=>({t:(key,vars)=>vars?key+JSON.stringify(vars):key});' : 'export const OAUTH_CHANGED_EVENT="oauth-changed";' }));
  } }] });
stop();

const SESSION = '0123456789abcdef0123456789abcdef';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A minimal hook runtime: state by position, effects run when their dependencies change, cleanups run before the next run. */
function mount(props) {
  const slots = [], events = [], timeouts = new Map(); let cursor = 0, nextTimer = 1, effects = [], listeners = new Map();
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: initial }; return [slots[i].value, next => { slots[i].value = next; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback(callback) { cursor++; return callback; },
    useEffect(effect, deps) { const i = cursor++; const slot = slots[i] ??= {}; if (!same(slot.deps, deps)) { effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); slot.deps = deps; }); } },
  };
  const window = { location: { hostname: 'localhost' }, open: url => events.push(['open', url]), dispatchEvent: event => { events.push(['event', event.type]); return true; },
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    setTimeout: (fn) => { const id = nextTimer++; timeouts.set(id, fn); return id; }, clearTimeout: id => timeouts.delete(id) };
  const module = { exports: {} };
  runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports, require: name => name === 'react' ? hooks : requireUi(name),
    window, Event: class { constructor(type) { this.type = type; } }, navigator: {}, Response, URL, Headers, AbortController, setTimeout, clearTimeout }, { timeout: 2000 });
  const Component = module.exports.AccountLoginButton;
  const expand = node => {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    const element = typeof node.type === 'function' ? node.type(node.props) : node;
    const props = element?.props ?? {};
    return element && props.children !== undefined ? { ...element, props: { ...props, children: expand(props.children) } } : element;
  };
  const flat = node => node == null || typeof node === 'boolean' ? [] : typeof node !== 'object' ? [node] : Array.isArray(node) ? node.flatMap(flat) : [node, ...flat(node.props?.children)];
  const render = () => { cursor = 0; effects = []; const tree = expand(Component(props)); for (const run of effects) run(); return tree; };
  return { render, events, timeouts, nodes: tree => flat(tree).filter(n => typeof n === 'object'), text: tree => flat(tree).filter(n => typeof n !== 'object').join('|'),
    /** Lets every promise that is already resolvable run to its end (an event-loop turn, not a wait on a clock). */
    settle: async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); } };
}

/** A fake server whose approval answers come from a list: `pending` N times, then the ending. */
function server(answers) {
  const calls = [];
  const request = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/switch') return json({ sessionId: SESSION, userCode: 'ABCD-1234', verificationUrl: 'https://auth.example/device', flow: 'device' });
    return json(answers.shift());
  };
  return { calls, request };
}

/** The test's timers: nothing runs until the test says so, and a timer that was cleared never runs. */
function fakeTimers() {
  let next = 1; const pending = new Map();
  return { set: (run) => { const id = next++; pending.set(id, run); return id; }, clear: id => pending.delete(id), count: () => pending.size,
    fire() { const [id, run] = [...pending][0]; pending.delete(id); run(); } };
}

const buttonOf = (m, tree) => m.nodes(tree).find(n => n.type === 'button');

test('a waiting login is asked about again after every "pending" until it is approved, then the card says it is connected and tells everyone', async () => {
  const s = server([{ status: 'pending' }, { status: 'pending' }, { status: 'pending' }, { status: 'complete' }]), timers = fakeTimers();
  const m = mount({ provider: 'codex', intent: 'connect', onComplete() {}, injected: { request: s.request, timers } });
  m.render();
  buttonOf(m, m.render()).props.onClick();
  await m.settle();
  let tree = m.render();
  assert.match(m.text(tree), /ABCD-1234/, 'the code is shown while waiting');
  assert.deepEqual(m.events.filter(e => e[0] === 'open'), [['open', 'https://auth.example/device']]);
  for (let round = 1; round <= 3; round++) {
    assert.equal(timers.count(), 1, `exactly one question is scheduled (round ${round})`);
    timers.fire(); await m.settle();
    tree = m.render();
    assert.match(m.text(tree), /ABCD-1234/, 'still waiting after a pending answer');
  }
  assert.equal(timers.count(), 1, 'a fourth question is scheduled after the third pending');
  timers.fire(); await m.settle();
  tree = m.render();
  assert.doesNotMatch(m.text(tree), /ABCD-1234|waitingApproval/, 'the waiting panel is closed');
  assert.match(m.text(tree), /settings\.account\.loginDone/);
  assert.deepEqual(m.events.filter(e => e[0] === 'event'), [['event', 'oauth-changed']], 'every screen is told once that the account changed');
  assert.equal(timers.count(), 0, 'nothing is asked about a finished login');
  assert.equal(s.calls.filter(c => c.startsWith('GET')).length, 4);
});

test('a login that fails while waiting shows its reason, not a waiting panel, and stops asking', async () => {
  const s = server([{ status: 'pending' }, { status: 'pending' }, { status: 'error', code: 'LOGIN_DENIED' }]), timers = fakeTimers();
  const m = mount({ provider: 'grok', intent: 'relogin', onComplete() {}, injected: { request: s.request, timers } });
  m.render(); buttonOf(m, m.render()).props.onClick(); await m.settle();
  for (let i = 0; i < 3; i++) { timers.fire(); await m.settle(); m.render(); }
  const tree = m.render();
  assert.match(m.text(tree), /settings\.account\.loginError\.LOGIN_DENIED/);
  assert.doesNotMatch(m.text(tree), /ABCD-1234/);
  assert.equal(timers.count(), 0);
  assert.ok(m.nodes(tree).some(n => n.type === 'button' && /tryAgain/.test(m.text(n))), 'and the button offers another go');
  assert.deepEqual(m.events.filter(e => e[0] === 'event'), [], 'a failed login changes nothing for the other screens');
});

test('one failed question is not a verdict: the next one is still asked', async () => {
  let calls = 0;
  const request = async (url) => { if (url === '/api/auth/switch') return json({ sessionId: SESSION, userCode: 'C', verificationUrl: 'https://x/y' }); if (calls++ === 0) throw new TypeError('fetch failed'); return json({ status: 'complete' }); };
  const timers = fakeTimers();
  const m = mount({ provider: 'codex', intent: 'connect', onComplete() {}, injected: { request, timers } });
  m.render(); buttonOf(m, m.render()).props.onClick(); await m.settle();
  timers.fire(); await m.settle();
  assert.equal(timers.count(), 1, 'a question was lost, another is scheduled');
  timers.fire(); await m.settle();
  assert.match(m.text(m.render()), /loginDone/);
});

test('cancelling a waiting login cancels the timer too', async () => {
  const s = server([{ status: 'pending' }]), timers = fakeTimers();
  const m = mount({ provider: 'codex', intent: 'connect', onComplete() {}, injected: { request: s.request, timers } });
  m.render(); buttonOf(m, m.render()).props.onClick(); await m.settle();
  const cancel = m.nodes(m.render()).find(n => n.type === 'button' && /action\.cancel/.test(m.text(n)));
  cancel.props.onClick(); await m.settle();
  assert.equal(timers.count(), 0);
  assert.match(m.text(m.render()), /settings\.account\.action\.connect/, 'back to the connect button');
});
