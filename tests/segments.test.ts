import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { segmentFixture } from './_segmentFixture.ts';
import { kieSegmentPort } from '../cloud/segmentPort.ts';
import { listHistoryRows } from '../lib/historyList.ts';
import { removeSegmentsOf } from '../lib/segments/remove.ts';

test('분할은 크레딧 없이 축소 JPEG를 보내고 실제 PNG와 manifest를 보관한다', async t => {
  const f = await segmentFixture(t);
  assert.equal((await f.get()).state, 'none');
  assert.equal((await f.post()).status, 202);
  f.release();
  await f.service.drain();
  const result = await f.get(), hash = createHash('sha256').update(f.source).digest('hex');
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items.map(item => [item.index, item.name, item.width, item.height]),
    [[0, '고양이', 20, 30], [1, '나무', 20, 30]]);
  const manifest = JSON.parse(await readFile(join(f.root, 'segments', hash, 'manifest.json'), 'utf8'));
  assert.equal(manifest.sourceHash, hash);
  assert.deepEqual(manifest.segments.map(item => item.file), ['0.png', '1.png']);
  assert.deepEqual(Buffer.from(await (await fetch(f.local.base + result.items[0].url)).arrayBuffer()), f.png);
  assert.deepEqual(await readFile(join(f.root, 'source.png')), f.source);
  assert.equal(f.cloud.wallet.balance('fixture-account').spent, 0);
  assert.equal((await f.post()).body.state, 'ready');
  assert.equal(f.submits(), 1);
});
test('동시 중복 POST는 실행 중 작업 하나를 재사용한다', async t => {
  const f = await segmentFixture(t);
  const results = await Promise.all([f.post(), f.post()]);
  assert.deepEqual(results.map(result => result.body.state), ['running', 'running']);
  f.release(); await f.service.drain();
  assert.equal(f.submits(), 1);
  assert.equal((await f.get()).state, 'ready');
});
for (const options of [{ failure: true }, { partial: true }]) {
  test(`실패 결과는 manifest나 일부 결과를 공개하지 않는다 ${JSON.stringify(options)}`, async t => {
    const f = await segmentFixture(t, options);
    await f.post(); f.release(); await f.service.drain();
    const result = await f.get();
    assert.equal(result.state, 'failed');
    assert.equal(result.code, options.failure ? 'CLOUD_SEGMENT_FAILED' : 'SEGMENT_PNG_INVALID');
    assert.deepEqual(result.items, []);
    if (options.partial) assert.deepEqual(await readdir(join(f.root, 'segments')), []);
  });
}
test('로그아웃은 HTTP 오류 대신 signedOut을 반환한다', async t => {
  const f = await segmentFixture(t, { signedOut: true });
  assert.deepEqual(await f.post(), { status: 200, body: { state: 'signedOut', items: [] } });
  assert.equal((await f.get()).state, 'signedOut');
  assert.equal(f.submits(), 0);
});
test('경로 이탈과 외부 심볼릭 링크를 거절한다', async t => {
  const f = await segmentFixture(t);
  await symlink('/etc/hosts', join(f.root, 'link.png'));
  for (const filename of ['../outside.png', '/etc/hosts', 'foo\\bar.png', 'link.png']) {
    const response = await f.post(filename);
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'SEGMENT_INVALID_FILENAME');
  }
  assert.equal(f.submits(), 0);
});
test('잘못된 원본은 실패로 표면화하고 외부 제출을 하지 않는다', async t => {
  const f = await segmentFixture(t);
  await writeFile(join(f.root, 'bad.png'), 'not image');
  await f.post('bad.png'); await f.service.drain();
  const response = await fetch(f.local.base + '/api/segments?filename=bad.png');
  assert.equal((await response.json()).code, 'SEGMENT_SOURCE_INVALID');
  assert.equal(f.submits(), 0);
});
test('설정하지 않은 서버 키는 인증 후 disabled를 반환한다', async t => {
  const f = await segmentFixture(t, { disabled: true });
  const response = await f.cloudPost();
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { code: 'CLOUD_SEGMENT_DISABLED' });
  assert.equal(f.submits(), 0);
});
test('계정별 시간 제한은 크레딧과 무관하게 적용된다', async t => {
  const f = await segmentFixture(t, { limit: 1 });
  await f.post(); f.release(); await f.service.drain();
  const response = await f.cloudPost();
  assert.equal(response.status, 429);
  assert.deepEqual(response.body, { code: 'CLOUD_SEGMENT_RATE_LIMITED' });
  assert.equal(f.submits(), 1);
});
test('인증 없는 제출과 다른 계정 작업 조회는 차단된다', async t => {
  const f = await segmentFixture(t);
  assert.equal((await fetch(f.base + '/v1/segments', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const result = await f.post();
  assert.equal(result.status, 202);
  f.release(); await f.service.drain();
  assert.equal((await fetch(f.base + '/v1/segments/missing', {
    headers: { authorization: `Bearer ${f.token}` } })).status, 404);
});
test('Kie 어댑터는 업로드와 작업 결과를 실제 프로토콜로 해석한다', async () => {
  const calls: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = String(input); calls.push(url);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fake-key');
    if (url.includes('file-base64-upload')) {
      assert.equal(JSON.parse(String(init?.body)).base64Data, 'data:image/jpeg;base64,YQ==');
      return Response.json({ code: 200, data: { downloadUrl: 'https://cdn.example/source.jpg' } });
    }
    if (url.endsWith('createTask')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { model: 'grok-imagine-image-2-0/segment-map',
        input: { image_url: 'https://cdn.example/source.jpg' } });
      return Response.json({ code: 200, data: { taskId: 'task-1' } });
    }
    return Response.json({ code: 200, data: { state: 'success', resultJson: JSON.stringify({
      resultObject: { segments: [{ index: 2, name: 'object', maskUrl: 'https://cdn.example/result.png' }] },
    }) } });
  };
  const port = kieSegmentPort('fake-key', transport);
  const id = await port.submit('data:image/jpeg;base64,YQ==');
  assert.equal(id, 'task-1');
  assert.deepEqual(await port.inspect(id), { state: 'ready', code: null,
    segments: [{ index: 2, name: 'object', maskUrl: 'https://cdn.example/result.png' }] });
  assert.equal(calls.length, 3);
});
test('Kie internal error는 비밀이나 공급자 메시지 없이 실패 코드가 된다', async () => {
  const port = kieSegmentPort('fake', async () => Response.json({ code: 200,
    data: { state: 'fail', failMsg: 'internal error', resultJson: null } }));
  assert.deepEqual(await port.inspect('task'), { state: 'failed', segments: [], code: 'CLOUD_SEGMENT_FAILED' });
});

test('분할 조각은 라이브러리 목록에 섞이지 않는다', async t => {
  const f = await segmentFixture(t);
  await f.post();
  f.release();
  await f.service.drain();
  assert.equal((await f.get()).state, 'ready');
  assert.deepEqual((await listHistoryRows(f.root)).map(row => row.filename), ['source.png']);
});

test('원본을 지우면 그 조각 폴더만 함께 지운다', async t => {
  const f = await segmentFixture(t);
  await f.post();
  f.release();
  await f.service.drain();
  const hash = createHash('sha256').update(f.source).digest('hex');
  await writeFile(join(f.root, 'segments', 'other'), 'keep');
  await removeSegmentsOf(join(f.root, 'source.png'), f.root);
  assert.deepEqual(await readdir(join(f.root, 'segments')), ['other']);
  assert.ok(!(await readdir(join(f.root, 'segments'))).includes(hash));
  await removeSegmentsOf(join(f.root, 'gone.png'), f.root);
});

test('동의를 요구하는 서버는 동의 전 이미지를 공급자로 보내지 않는다', async t => {
  const f = await segmentFixture(t, { requireConsent: true });
  const denied = await f.cloudPost();
  assert.equal(denied.status, 403);
  assert.equal(f.submits(), 0);
});
