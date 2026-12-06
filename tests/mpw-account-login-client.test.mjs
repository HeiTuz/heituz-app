import test from 'node:test';
import assert from 'node:assert/strict';
import { build, stop } from 'esbuild';

const compiled = await build({ entryPoints: ['ui/src/lib/mpwAccountLogin.ts'], bundle: true, write: false,
  platform: 'node', format: 'esm', logLevel: 'silent' });
const { createClaudeMpwLoginClient } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
stop();
const path = '/api/mpw/accounts/claude/login';
function fixture(handle) {
  const requests = [], states = []; let completed = 0;
  const client = createClaudeMpwLoginClient(state => states.push(state), () => { completed++; }, async (url, init = {}) => {
    const input = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(input); return handle(input);
  });
  return { client, requests, states, completed: () => completed };
}

test('creating/polling the client and settings refresh never starts auth; duplicate clicks start one login', async () => {
  const f = fixture(() => ({ sessionId: 'mock-session', status: 'pending' }));
  await f.client.poll(); assert.equal(f.requests.length, 0);
  await Promise.all([f.client.start(), f.client.start()]);
  assert.deepEqual(f.requests, [{ url: path, method: 'POST', body: { explicitRequest: true } }]);
  assert.equal(f.states.at(-1).phase, 'pending');
  await f.client.poll(); assert.equal(f.requests[1].method, 'GET');
  f.client.dispose();
});

test('only the bound completed session refreshes readiness; raw auth data is never published', async () => {
  const f = fixture(r => ({ sessionId: 'mock-session', status: r.method === 'GET' ? 'complete' : 'pending',
    stdout: 'PRIVATE', verificationUrl: 'PRIVATE', account: 'PRIVATE', token: 'PRIVATE' }));
  await f.client.start(); await f.client.poll(); await f.client.poll();
  assert.equal(f.completed(), 1);
  assert.equal(f.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(f.states), /PRIVATE/);
});

test('unbound or failed auth status blocks completion and retains a cancelable session', async () => {
  for (const response of [() => ({ sessionId: 'other-session', status: 'complete' }), () => { throw Error('PRIVATE'); }]) {
    const f = fixture(r => r.method === 'POST' ? { sessionId: 'mock-session', status: 'pending' } : response());
    await f.client.start(); await f.client.poll();
    assert.equal(f.completed(), 0); assert.equal(f.states.at(-1).phase, 'error');
    assert.equal(f.states.at(-1).sessionId, 'mock-session');
    assert.doesNotMatch(JSON.stringify(f.states), /PRIVATE/);
  }
});

test('cancel while starting/unmount before POST delivery deletes the eventual bound session', async () => {
  for (const dispose of [false, true]) {
    let deliver;
    const gate = new Promise(resolve => { deliver = resolve; });
    const f = fixture(r => r.method === 'POST' ? gate : { sessionId: 'mock-session', status: 'canceled' });
    const pending = f.client.start();
    if (dispose) f.client.dispose(); else await f.client.cancel();
    const before = f.states.length;
    deliver({ sessionId: 'mock-session', status: 'pending' }); await pending;
    assert.equal(f.requests.at(-1).method, 'DELETE');
    assert.equal(f.requests.at(-1).url, path + '/mock-session');
    assert.equal(f.states.length, before); assert.equal(f.completed(), 0);
  }
});

test('late completion after cancellation cannot refresh account readiness or start fallback', async () => {
  let deliver;
  const gate = new Promise(resolve => { deliver = resolve; });
  const f = fixture(r => r.method === 'GET' ? gate : { sessionId: 'mock-session', status: r.method === 'DELETE' ? 'canceled' : 'pending' });
  await f.client.start(); const poll = f.client.poll(); await f.client.cancel();
  deliver({ sessionId: 'mock-session', status: 'complete' }); await poll;
  assert.equal(f.completed(), 0); assert.equal(f.states.at(-1).phase, 'canceled');
  assert.deepEqual(f.requests.map(r => r.method), ['POST', 'GET', 'DELETE']);
});

test('overlapping status responses refresh readiness once', async () => {
  const f = fixture(r => ({ sessionId: 'mock-session', status: r.method === 'GET' ? 'complete' : 'pending' }));
  await f.client.start(); await Promise.all([f.client.poll(), f.client.poll()]);
  assert.equal(f.completed(), 1);
});

test('late failed status response cannot overwrite a confirmed completion', async () => {
  let rejectLate, polls = 0;
  const late = new Promise((_, reject) => { rejectLate = reject; });
  const f = fixture(r => r.method === 'GET' && ++polls === 2 ? late
    : { sessionId: 'mock-session', status: r.method === 'GET' ? 'complete' : 'pending' });
  await f.client.start(); const first = f.client.poll(), second = f.client.poll();
  await first; rejectLate(Error('PRIVATE_LATE_ERROR')); await second;
  assert.equal(f.completed(), 1); assert.equal(f.states.at(-1).phase, 'complete');
});
