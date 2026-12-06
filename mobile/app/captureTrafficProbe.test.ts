import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { observeCaptureTraffic, recordTrialMake } from './captureTrafficProbe.ts';

test('촬영 계측은 활성 구간의 요청만 세고 원래 호출 경로를 복구한다', async (t) => {
  const server = createServer((_req, res) => { res.end('ok'); });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const previous = process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT;
  const oldXhr = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
  const originalFetch = globalThis.fetch;
  const log = t.mock.method(console, 'info', () => undefined);
  class FakeXhr { send() { return 'sent'; } }
  const send = FakeXhr.prototype.send;
  try {
    process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT = '1';
    Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: FakeXhr });
    const finish = observeCaptureTraffic();
    try {
      recordTrialMake();
      assert.equal(await (await fetch(`http://127.0.0.1:${address.port}/capture-control`)).text(), 'ok');
      assert.equal(new FakeXhr().send(), 'sent');
    } finally { finish?.(); }
    recordTrialMake();
    assert.deepEqual(log.mock.calls[0].arguments, ['HeiTuzCaptureAudit', '{"fetch":1,"xhr":1,"trialCloud":1}']);
    assert.equal(globalThis.fetch, originalFetch);
    assert.equal(FakeXhr.prototype.send, send);
  } finally {
    if (oldXhr) Object.defineProperty(globalThis, 'XMLHttpRequest', oldXhr);
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest');
    if (previous === undefined) delete process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT;
    else process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
