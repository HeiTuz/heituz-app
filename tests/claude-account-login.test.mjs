import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createClaudeAccountLogin, createClaudeAccountLoginHandler } from '../desktop/lib/claude-account-login.mjs';

function fixture(ready = async () => true) {
  const calls = [], children = [], timers = new Map();
  let checked = 0, nextTimer = 0;
  const login = createClaudeAccountLogin({ resolveExecutable: () => '/synthetic/official-claude',
    spawnProcess: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.signals = [];
      child.kill = signal => { child.signals.push(signal); return true; };
      children.push(child);
      return child;
    },
    isReady: async executable => { checked++; assert.equal(executable, '/synthetic/official-claude'); return ready(); },
    schedule: callback => { timers.set(++nextTimer, callback); return nextTimer; }, unschedule: id => timers.delete(id),
  });
  return { login, calls, children, timers, checked: () => checked };
}
const start = login => login.start({ explicitRequest: true });
const origin = 'http://127.0.0.1:47333', path = '/api/mpw/accounts/claude/login';
const req = (suffix = '', method = 'GET', body, source = origin) => new Request(origin + path + suffix,
  { method, headers: { Origin: source }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test('construction, bound reads, cancel of unknown ID and non-explicit requests never spawn', () => {
  const f = fixture();
  f.login.status('unknown'); f.login.cancel('unknown'); f.login.start(); f.login.start({ explicitRequest: false });
  assert.equal(f.calls.length, 0); assert.equal(f.checked(), 0);
});

test('explicit login is single-flight, subscription-only and all auth output is ignored', () => {
  const f = fixture(), view = start(f.login);
  assert.deepEqual(start(f.login), view);
  assert.equal(f.calls.length, 1);
  const [executable, args, options] = f.calls[0];
  assert.equal(executable, '/synthetic/official-claude');
  assert.deepEqual(args, ['auth', 'login', '--claudeai']);
  assert.deepEqual(options.stdio, ['ignore', 'ignore', 'ignore']);
  assert.equal(options.shell, false);
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'LANG', 'PATH']);
  assert.deepEqual(Object.keys(view).sort(), ['sessionId', 'status']);
  assert.equal(f.children[0].listenerCount('data'), 0);
  f.login.cancel(view.sessionId); f.children[0].emit('close', null);
  assert.equal(f.timers.size, 0);
});

test('successful exit is pending until the official subscription auth status confirms readiness', async () => {
  let done;
  const ready = new Promise(resolve => { done = resolve; });
  const f = fixture(() => ready), view = start(f.login);
  const completion = f.children[0].listeners('close')[0](0);
  assert.equal(f.checked(), 1);
  assert.equal(f.login.status(view.sessionId).status, 'pending');
  done(true); await completion;
  assert.equal(f.login.status(view.sessionId).status, 'complete');
  assert.equal(f.timers.size, 0);
});

test('logged-out, API-only and failed auth status never become connected; error detail stays private', async () => {
  for (const ready of [async () => false, async () => { throw Error('PRIVATE_URL_TOKEN_ACCOUNT'); }]) {
    const f = fixture(ready), view = start(f.login);
    const closed = f.children[0].listeners('close')[0];
    await closed(0);
    assert.equal(f.login.status(view.sessionId).status, 'error');
    assert.equal(f.login.status(view.sessionId).code, 'CLAUDE_LOGIN_UNVERIFIED');
    assert.doesNotMatch(JSON.stringify(f.login.status(view.sessionId)), /PRIVATE/);
  }
});

test('cancel/timeout are bound, kill stalled processes and reject late successful completion', async () => {
  for (const timeout of [false, true]) {
    const f = fixture(), view = start(f.login), child = f.children[0];
    f.login.cancel('different-session'); assert.deepEqual(child.signals, []);
    if (timeout) [...f.timers.values()][0](); else f.login.cancel(view.sessionId);
    assert.deepEqual(child.signals, ['SIGTERM']);
    assert.equal(start(f.login).status, timeout ? 'expired' : 'canceled');
    assert.equal(f.calls.length, 1);
    [...f.timers.values()].at(-1)();
    assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
    await child.listeners('close')[0](0);
    assert.equal(f.checked(), 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.login.status(view.sessionId).status, timeout ? 'expired' : 'canceled');
  }
});

test('cancel during auth-status verification and disposal cannot publish a late complete', async () => {
  let done;
  const gate = new Promise(resolve => { done = resolve; });
  const f = fixture(() => gate), view = start(f.login);
  const completion = f.children[0].listeners('close')[0](0);
  f.login.dispose(); done(true); await completion;
  assert.equal(f.login.status(view.sessionId).status, 'canceled');
  assert.equal(f.timers.size, 0);
  start(f.login); assert.equal(f.calls.length, 1);
});

test('missing executable and spawn errors return only a fixed code without private error output', () => {
  for (const options of [{ resolveExecutable: () => null }, { resolveExecutable: () => { throw Error('PRIVATE_DISCOVERY'); } },
    { resolveExecutable: () => '/synthetic/official', spawnProcess: () => { throw Error('PRIVATE_PROCESS'); } }]) {
    const result = start(createClaudeAccountLogin(options));
    assert.equal(result.status, 'error');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

test('HTTP adapter rejects implicit/cross-origin starts; reads and cancellation are bound and private', async () => {
  const f = fixture(), handler = createClaudeAccountLoginHandler(f.login);
  assert.equal((await handler(req('', 'GET'))).status, 400);
  assert.equal((await handler(req('', 'POST', {}))).status, 400);
  assert.equal((await handler(req('', 'POST', { explicitRequest: true }, 'https://foreign.invalid'))).status, 403);
  assert.equal(await handler(new Request(origin + '/api/mpw/status')), null);
  assert.equal(f.calls.length, 0);
  const response = await handler(req('', 'POST', { explicitRequest: true }));
  assert.equal(response.status, 202); assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const view = await response.json();
  assert.deepEqual(await (await handler(req('/' + view.sessionId))).json(), view);
  assert.equal((await (await handler(req('/wrong'))).json()).status, 'expired');
  assert.equal((await (await handler(req('/' + view.sessionId, 'DELETE'))).json()).status, 'canceled');
  f.children[0].emit('close', null);
});
