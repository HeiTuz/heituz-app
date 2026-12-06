import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { segmentFixture } from './_segmentFixture.ts';
import { loadParentNodeB64 } from '../lib/nodeHelpers.ts';
import { getHistoryIndex } from '../lib/historyIndex.ts';
import { promoteSegment, promotedSegmentName } from '../lib/segments/promote.ts';
import { removeSegmentsOf } from '../lib/segments/remove.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';

type Fixture = Awaited<ReturnType<typeof segmentFixture>>;

/** A finished segment run: the manifest and its two cut-outs are in the library, no cloud call is pending. */
async function segmented(t: test.TestContext, options: Parameters<typeof segmentFixture>[1] = {}) {
  const f = await segmentFixture(t, options);
  await f.post();
  f.release();
  await f.service.drain();
  const hash = createHash('sha256').update(f.source).digest('hex');
  return { f, hash, file: (index: number) => `segments/${hash}/${index}.png` };
}
const promote = async (f: Fixture, body: Record<string, unknown>) => {
  const response = await fetch(f.local.base + '/api/segments/promote', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const flatFiles = async (f: Fixture) => (await readdir(f.root)).filter(name => name.startsWith('seg_')).sort();
const nodeContext = (f: Fixture) => ({ rootDir: f.root, config: { storage: { generatedDir: f.root } } }) as unknown as RuntimeContext;

test('같은 요청을 두 번 보내도 파일은 하나이고 이름이 같다', async t => {
  const { f, hash, file } = await segmented(t);
  const first = await promote(f, { source: 'source.png', file: file(0) });
  const second = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(first.body.filename, promotedSegmentName(hash, 0));
  assert.deepEqual({ ...second.body, created: true }, first.body);
  assert.equal(first.body.stem, `seg_${hash}_0`);
  assert.equal(first.body.url, `/generated/seg_${hash}_0.png`);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
  assert.deepEqual(await readFile(join(f.root, first.body.filename)), f.png);
});

test('동시에 같은 요청이 와도 파일은 하나다', async t => {
  const { f, hash, file } = await segmented(t);
  const results = await Promise.all([1, 2, 3].map(() => promote(f, { source: 'source.png', file: file(1) })));
  assert.deepEqual(new Set(results.map(result => result.body.filename)), new Set([promotedSegmentName(hash, 1)]));
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_1.png`, `seg_${hash}_1.png.json`]);
});

/** A promotion held just before it reads the cut-out, so a second request can arrive while it is in flight. */
function held() {
  let release!: () => void, reads = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return { release, reads: () => reads, hooks: { beforeRead: async () => { reads++; await gate; } } };
}

test('같은 원본의 동시 요청은 한 번의 승격을 나눠 쓴다', async t => {
  const { f, file } = await segmented(t);
  const gate = held();
  const input = { source: 'source.png', file: file(0) };
  const first = promoteSegment(f.root, input, gate.hooks);
  const second = promoteSegment(f.root, { ...input }, gate.hooks);
  assert.equal(second, first);
  gate.release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(gate.reads(), 1);
  assert.deepEqual(a, b);
  assert.equal(a.created, true);
});

// The timeout turns a regression (the second request borrowing the held first one) into a failure instead of a hang.
test('원본이 다른 동시 요청은 합치지 않고 따로 거절한다', { timeout: 10_000 }, async t => {
  const { f, hash, file } = await segmented(t);
  await writeFile(join(f.root, 'other.png'), Buffer.concat([f.source, Buffer.from('x')]));
  const gate = held();
  const good = promoteSegment(f.root, { source: 'source.png', file: file(0) }, gate.hooks);
  // The first request is still held; the second must fail on its own source, not borrow the first one's answer.
  await assert.rejects(promoteSegment(f.root, { source: 'other.png', file: file(0) }, gate.hooks),
    (error: { code?: string; status?: number }) => error.code === 'SEGMENT_SOURCE_MISMATCH' && error.status === 409);
  gate.release();
  assert.equal((await good).filename, promotedSegmentName(hash, 0));
  assert.equal(gate.reads(), 1);
});

test('조각마다 다른 이름이 나온다', async t => {
  const { f, hash, file } = await segmented(t);
  await promote(f, { source: 'source.png', file: file(0) });
  await promote(f, { source: 'source.png', file: file(1) });
  assert.deepEqual(await flatFiles(f), [0, 1].flatMap(index => [`seg_${hash}_${index}.png`, `seg_${hash}_${index}.png.json`]));
});

test('manifest에 없는 조각은 거절하고 아무것도 쓰지 않는다', async t => {
  const { f, hash, file } = await segmented(t);
  await mkdir(join(f.root, 'segments', 'f'.repeat(64)), { recursive: true });
  await writeFile(join(f.root, 'segments', hash, '7.png'), f.png);
  for (const name of [file(7), file(2), `segments/${'f'.repeat(64)}/0.png`]) {
    const answer = await promote(f, { source: 'source.png', file: name });
    assert.ok([404, 409].includes(answer.status), `${name} -> ${answer.status}`);
  }
  assert.deepEqual(await flatFiles(f), []);
});

test('탈출 경로와 형식이 다른 경로는 거절한다', async t => {
  const { f, hash } = await segmented(t);
  await writeFile(join(f.root, 'outside.png'), f.png);
  const bad = [`segments/${hash}/../../outside.png`, '../outside.png', '/etc/hosts', `segments/${hash}/0.png/..`,
    `segments/${hash}\\0.png`, `segments/${hash.toUpperCase()}/0.png`, `segments/${hash}/0.png.json`, `segments/${hash}/manifest.json`,
    `segments/${hash}/00.png `, 'source.png', ''];
  for (const name of bad) {
    const answer = await promote(f, { source: 'source.png', file: name });
    assert.ok(answer.status === 400, `${JSON.stringify(name)} -> ${answer.status}`);
  }
  for (const source of ['../outside.png', '/etc/hosts', 'foo\\bar.png']) {
    const answer = await promote(f, { source, file: `segments/${hash}/0.png` });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.code, 'SEGMENT_INVALID_FILENAME');
  }
  assert.deepEqual(await flatFiles(f), []);
});

test('원본 sha가 맞지 않으면 거절한다', async t => {
  const { f, file } = await segmented(t);
  await writeFile(join(f.root, 'other.png'), Buffer.concat([f.source, Buffer.from('x')]));
  const answer = await promote(f, { source: 'other.png', file: file(0) });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.code, 'SEGMENT_SOURCE_MISMATCH');
  const missing = await promote(f, { source: 'nope.png', file: file(0) });
  assert.equal(missing.status, 404);
  assert.deepEqual(await flatFiles(f), []);
});

test('조각 폴더의 심볼릭 링크는 읽지 않는다', async t => {
  const { f, hash, file } = await segmented(t);
  await rm(join(f.root, 'segments', hash, '0.png'));
  await writeFile(join(f.root, 'outside.png'), f.png);
  await symlink(join(f.root, 'outside.png'), join(f.root, 'segments', hash, '0.png'));
  const answer = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(answer.status, 404);
  assert.deepEqual(await flatFiles(f), []);
});

test('알 수 없는 본문 필드와 빈 본문은 400이다', async t => {
  const { f, file } = await segmented(t);
  assert.equal((await promote(f, { source: 'source.png', file: file(0), extra: 1 })).status, 400);
  assert.equal((await promote(f, {})).status, 400);
  assert.deepEqual(await flatFiles(f), []);
});

test('사이드카는 조각의 출처와 이름을 담는다', async t => {
  const { f, hash, file } = await segmented(t);
  const answer = await promote(f, { source: 'source.png', file: file(1), sessionId: 'session-1' });
  const sidecar = JSON.parse(await readFile(join(f.root, `${answer.body.filename}.json`), 'utf8'));
  const manifest = JSON.parse(await readFile(join(f.root, 'segments', hash, 'manifest.json'), 'utf8'));
  assert.deepEqual(sidecar, {
    kind: 'segment', derivedFrom: 'source.png', sourceHash: hash, segmentIndex: 1, name: '나무',
    model: 'grok-imagine-image-2-0/segment-map', provider: 'cloud', format: 'png', width: 20, height: 30, size: '20x30',
    createdAt: Date.parse(manifest.createdAt), sessionId: 'session-1',
  });
  assert.equal(answer.body.name, '나무');
  assert.equal(answer.body.index, 1);
});

test('다른 sessionId로 다시 불러도 이름과 기존 기록은 바뀌지 않는다', async t => {
  const { f, file } = await segmented(t);
  const first = await promote(f, { source: 'source.png', file: file(0), sessionId: 'a' });
  const before = await readFile(join(f.root, `${first.body.filename}.json`), 'utf8');
  const second = await promote(f, { source: 'source.png', file: file(0), sessionId: 'b' });
  assert.equal(second.status, 200);
  assert.equal(second.body.filename, first.body.filename);
  assert.equal(await readFile(join(f.root, `${first.body.filename}.json`), 'utf8'), before);
});

test('승격본은 loadParentNodeB64(stem)로 바이트 그대로 읽힌다', async t => {
  const { f, file } = await segmented(t);
  const answer = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(await loadParentNodeB64(nodeContext(f), answer.body.stem), f.png.toString('base64'));
});

test('클라우드와 지갑을 건드리지 않는다', async t => {
  const { f, file } = await segmented(t);
  const submits = f.submits(), inspects = f.inspects();
  assert.equal(submits, 1);
  await promote(f, { source: 'source.png', file: file(0) });
  await promote(f, { source: 'source.png', file: file(0) });
  await promote(f, { source: 'source.png', file: file(1) });
  assert.equal(f.submits(), submits);
  assert.equal(f.inspects(), inspects);
  assert.equal(f.cloud.wallet.balance('fixture-account').spent, 0);
});

test('원본을 휴지통에 넣어 조각 폴더가 지워져도 승격본은 남는다', async t => {
  const { f, hash, file } = await segmented(t);
  const answer = await promote(f, { source: 'source.png', file: file(0) });
  await removeSegmentsOf(join(f.root, 'source.png'), f.root);
  assert.deepEqual(await readdir(join(f.root, 'segments')), []);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
  assert.equal(await loadParentNodeB64(nodeContext(f), answer.body.stem), f.png.toString('base64'));
  // 조각 목록이 없으니 같은 조각을 다시 승격할 수는 없다.
  assert.equal((await promote(f, { source: 'source.png', file: file(0) })).status, 404);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
});

test('사이드카만 남은 중단 상태는 다시 불러 이미지를 채운다', async t => {
  const { f, hash, file } = await segmented(t);
  const first = await promote(f, { source: 'source.png', file: file(0) });
  await rm(join(f.root, first.body.filename));
  const again = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(again.status, 201);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
  assert.deepEqual(await readFile(join(f.root, again.body.filename)), f.png);
});

test('같은 이름에 다른 파일이 있으면 덮어쓰지 않고 거절한다', async t => {
  const { f, hash, file } = await segmented(t);
  const squatter = Buffer.from('not the cut-out');
  await writeFile(join(f.root, promotedSegmentName(hash, 0)), squatter);
  const answer = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.code, 'SEGMENT_PROMOTE_CONFLICT');
  assert.deepEqual(await readFile(join(f.root, promotedSegmentName(hash, 0))), squatter);
  // The squatter's neighbour is not marked as a cut-out: no record was written, and a retry still refuses.
  assert.deepEqual(await flatFiles(f), [promotedSegmentName(hash, 0)]);
  assert.equal((await promote(f, { source: 'source.png', file: file(0) })).status, 409);
  assert.deepEqual(await flatFiles(f), [promotedSegmentName(hash, 0)]);
});

test('이미지는 있고 기록만 지워진 상태를 채우면 이력 색인을 새로 만든다', async t => {
  const { f, hash, file } = await segmented(t);
  const first = await promote(f, { source: 'source.png', file: file(0) });
  const before = await getHistoryIndex(f.root);
  assert.equal(await getHistoryIndex(f.root), before);
  await rm(join(f.root, `${first.body.filename}.json`));
  const again = await promote(f, { source: 'source.png', file: file(0) });
  assert.equal(again.status, 200);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
  assert.notEqual(await getHistoryIndex(f.root), before);
});

test('승격 중 만든 임시 파일이 남지 않는다', async t => {
  const { f, file } = await segmented(t);
  await promote(f, { source: 'source.png', file: file(0) });
  assert.deepEqual((await readdir(f.root)).filter(name => name.startsWith('.staging-') || name.endsWith('.tmp')), []);
});

test('이미지 쓰기가 충돌이 아닌 오류로 실패하면 방금 쓴 기록도 거둔다', async t => {
  const { f, hash, file } = await segmented(t);
  const input = { source: 'source.png', file: file(0) };
  const failure = new Error('disk full');
  await assert.rejects(promoteSegment(f.root, input, { beforeImage: async () => { throw failure; } }), failure);
  assert.deepEqual(await flatFiles(f), [], '기록 파일이 고아로 남지 않는다');
  // 거둔 뒤의 재시도는 처음부터 다시 쓴다.
  const again = await promote(f, input);
  assert.equal(again.status, 201);
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png`, `seg_${hash}_0.png.json`]);
});

test('이미 있던 기록은 이미지 쓰기가 실패해도 지우지 않는다', async t => {
  const { f, hash, file } = await segmented(t);
  const input = { source: 'source.png', file: file(0) };
  const first = await promote(f, input);
  await rm(join(f.root, first.body.filename));
  await assert.rejects(promoteSegment(f.root, input, { beforeImage: async () => { throw new Error('disk full'); } }), { message: 'disk full' });
  assert.deepEqual(await flatFiles(f), [`seg_${hash}_0.png.json`], '남아 있던 기록은 그대로다');
});
