import test from 'node:test';
import assert from 'node:assert/strict';
import { registerClaudeLoginRoutes } from '../routes/mpw-claude-login.ts';

function routes(login) {
  const handlers = {};
  registerClaudeLoginRoutes({ post: (p, h) => { handlers.post = h; }, get: (p, h) => { handlers.get = h; }, delete: (p, h) => { handlers.delete = h; } }, login);
  const call = (name, req) => {
    const out = { status: 200, headers: {} };
    const res = { status(code) { out.status = code; return res; }, set(k, v) { out.headers[k] = v; return res; }, json(body) { out.body = body; return res; } };
    handlers[name]({ get: key => req.headers?.[key.toLowerCase()], params: req.params ?? {}, body: req.body }, res);
    return out;
  };
  return call;
}
const fakeLogin = () => {
  const calls = [];
  return { calls, start: input => { calls.push(['start', input]); return { sessionId: 'abc-1', status: 'pending' }; },
    status: id => ({ sessionId: id, status: 'pending' }), cancel: id => { calls.push(['cancel', id]); return { sessionId: id, status: 'canceled' }; }, dispose() {} };
};

test('sign-in starts only from an explicit same-origin request and returns a session without any auth output', () => {
  const login = fakeLogin(), call = routes(login);
  assert.equal(call('post', { headers: { host: 'a:1' }, body: {} }).status, 400);
  assert.equal(call('post', { headers: { host: 'a:1' }, body: { explicitRequest: true, extra: 1 } }).status, 400);
  assert.equal(call('post', { headers: { host: 'a:1', origin: 'http://evil.example' }, body: { explicitRequest: true } }).status, 403);
  assert.equal(call('post', { headers: { host: 'a:1', 'sec-fetch-site': 'cross-site' }, body: { explicitRequest: true } }).status, 403);
  assert.equal(login.calls.length, 0, 'a refused request never starts the CLI');
  const ok = call('post', { headers: { host: 'a:1', origin: 'http://a:1' }, body: { explicitRequest: true } });
  assert.equal(ok.status, 202); assert.deepEqual(ok.body, { sessionId: 'abc-1', status: 'pending' });
  assert.equal(ok.headers['Cache-Control'], 'no-store');
});

test('a missing official CLI answers 503 and a session id is validated on read and cancel', () => {
  const login = { ...fakeLogin(), start: () => ({ status: 'error', code: 'CLAUDE_LOGIN_UNAVAILABLE' }) }, call = routes(login);
  assert.equal(call('post', { headers: {}, body: { explicitRequest: true } }).status, 503);
  assert.equal(call('get', { headers: {}, params: { id: '../x' } }).status, 400);
  assert.equal(call('delete', { headers: {}, params: { id: 'bad id' } }).status, 400);
  assert.deepEqual(call('get', { headers: {}, params: { id: 'abc-1' } }).body, { sessionId: 'abc-1', status: 'pending' });
  assert.equal(call('delete', { headers: { origin: 'http://evil.example', host: 'a:1' }, params: { id: 'abc-1' } }).status, 403);
  assert.equal(call('delete', { headers: {}, params: { id: 'abc-1' } }).body.status, 'canceled');
});
