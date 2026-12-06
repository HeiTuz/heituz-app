import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicWriteJson } from '../lib/atomicWrite.ts';
import { segmentFixture } from './_segmentFixture.ts';

type Fixture = Awaited<ReturnType<typeof segmentFixture>>;
const manifestPath = (f: Fixture) => join(f.root, 'segments', createHash('sha256').update(f.source).digest('hex'), 'manifest.json');
const readStored = async (f: Fixture) => JSON.parse(await readFile(manifestPath(f), 'utf8'));
async function run(f: Fixture) { await f.post(); f.release(); await f.service.drain(); }
/** The manifest an older app wrote: no positions, no frame. */
async function downgrade(f: Fixture) {
  const stored = await readStored(f);
  await writeFile(manifestPath(f), JSON.stringify({ sourceHash: stored.sourceHash, createdAt: stored.createdAt,
    segments: stored.segments.map(({ index, name, file, width, height }: Record<string, unknown>) => ({ index, name, file, width, height })) }));
}

// The shape every reader had before positions existed.
const v1Schema = z.object({ sourceHash: z.string(), createdAt: z.string(), segments: z.array(z.object({
  index: z.number(), name: z.string(), file: z.string(), width: z.number(), height: z.number() })) });

test('새 실행은 전송 프레임에서 조각 위치와 면적을 찾아 manifest v2로 저장한다', async t => {
  const f = await segmentFixture(t, { textured: true });
  await run(f);
  const stored = await readStored(f);
  assert.deepEqual([stored.placementVersion, stored.frame, stored.source], [1, { width: 1024, height: 512 }, { width: 1800, height: 900 }]);
  for (const item of stored.segments) {
    assert.deepEqual([item.place.x, item.place.y, item.place.method], [f.cutPlaces[item.index].x, f.cutPlaces[item.index].y, 'exact'], item.name);
    assert.ok(item.areaRatio > 0.005 && item.areaRatio < 0.5);
  }
  const answer = await f.get();
  assert.equal(answer.placementVersion, 1);
  assert.deepEqual(answer.frame, { width: 1024, height: 512 });
  assert.deepEqual(answer.items.map((item: { place: { x: number } }) => item.place.x), [40, 300]);
  assert.equal(f.cloud.wallet.balance('fixture-account').spent, 0);
});

test('EXIF 회전 원본은 회전된 크기가 source가 되고 위치는 회전된 프레임에서 찾는다', async t => {
  const f = await segmentFixture(t, { textured: true, orientation: 6 });
  await run(f);
  const stored = await readStored(f);
  assert.deepEqual([stored.frame, stored.source], [{ width: 512, height: 1024 }, { width: 900, height: 1800 }]);
  assert.deepEqual(stored.segments.map((item: { place: { x: number; y: number } }) => [item.place.x, item.place.y]), [[40, 30], [300, 200]]);
});

test('v2 manifest는 v1 스키마로도 그대로 읽히고 승격은 계속 동작한다', async t => {
  const f = await segmentFixture(t, { textured: true });
  await run(f);
  assert.equal(v1Schema.safeParse(await readStored(f)).success, true);
  const promoted = await fetch(f.local.base + '/api/segments/promote', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'source.png', file: (await f.get()).items[0].file }) });
  assert.ok([200, 201].includes(promoted.status));
});

test('위치를 못 찾은 조각은 place:null로 기록되고 목록에서는 빠지지 않는다', async t => {
  const f = await segmentFixture(t);
  await run(f);
  const stored = await readStored(f);
  assert.equal(stored.placementVersion, 1);
  assert.deepEqual(stored.segments.map((item: { place: unknown }) => item.place), [null, null]);
  assert.equal((await f.get()).items.length, 2);
  assert.equal((await f.locate()).body.placementVersion, 1);
});

test('예전 manifest는 locate가 같은 프레임을 다시 만들어 위치를 채우고 다시 찾지 않는다', async t => {
  const writes: string[] = [];
  const f = await segmentFixture(t, { textured: true, writeManifest: async (path, data) => { writes.push(path); await atomicWriteJson(path, data); } });
  await run(f);
  await downgrade(f);
  const before = await f.get();
  assert.equal(before.placementVersion, undefined);
  assert.equal(before.items[0].place, undefined);
  const answer = await f.locate();
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.items.map((item: { place: { x: number; y: number; method: string } }) => [item.place.x, item.place.y, item.place.method]),
    [[40, 30, 'exact'], [300, 200, 'exact']]);
  assert.deepEqual([answer.body.frame, answer.body.source], [{ width: 1024, height: 512 }, { width: 1800, height: 900 }]);
  assert.deepEqual((await readStored(f)).segments.map((item: { place: { x: number } }) => item.place.x), [40, 300]);
  await f.locate();
  assert.equal(writes.length, 1);
  assert.equal(f.submits(), 1);
});

test('동시에 온 위치 찾기는 한 번만 쓴다', async t => {
  let release: () => void = () => {}, started: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const begun = new Promise<void>(resolve => { started = resolve; });
  const writes: string[] = [];
  const f = await segmentFixture(t, { textured: true, writeManifest: async (path, data) => { writes.push(path); started(); await held; await atomicWriteJson(path, data); } });
  await run(f);
  await downgrade(f);
  const first = f.service.locate('source.png');
  await begun;
  const second = f.service.locate('source.png');
  release();
  const answers = await Promise.all([first, second]);
  assert.deepEqual(answers.map(answer => answer.placementVersion), [1, 1]);
  assert.equal(writes.length, 1);
});

test('locate는 없는 캐시를 404, 잘못된 파일명을 400으로 거절한다', async t => {
  const f = await segmentFixture(t);
  assert.deepEqual([(await f.locate()).status, (await f.locate()).body.code], [404, 'SEGMENT_NOT_FOUND']);
  const bad = await f.locate('../x.png');
  assert.deepEqual([bad.status, bad.body.code], [400, 'SEGMENT_INVALID_FILENAME']);
  assert.equal((await f.locate('')).status, 400);
});
