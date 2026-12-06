import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { Socket } from 'node:net';
import type { LookupAddress } from 'node:dns';

const sockets: string[] = [];
let answer: LookupAddress[] = [];
let download: typeof import('../lib/segments/service.ts').downloadSegment;
const restores: Array<() => void> = [];

before(async () => {
  const connect = mock.method(Socket.prototype, 'connect', () => { sockets.push('connect'); throw new Error('no sockets'); });
  restores.push(() => connect.mock.restore());
  const dns = mock.module('node:dns/promises', { namedExports: { lookup: async () => answer } });
  restores.push(() => dns.restore());
  ({ downloadSegment: download } = await import('../lib/segments/service.ts'));
});
after(() => { for (const restore of restores.reverse()) restore(); });

for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1']) {
  test(`사설 주소(${address})로 풀리는 이름은 연결 전에 거부한다`, async () => {
    answer = [{ address, family: address.includes(':') ? 6 : 4 }];
    await assert.rejects(download('https://mask.fixture.invalid/0.png', new AbortController().signal),
      error => Reflect.get(error as object, 'code') === 'SEGMENT_DOWNLOAD_FAILED');
    assert.deepEqual(sockets, []);
  });
}
