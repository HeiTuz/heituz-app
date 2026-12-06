import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { SEGMENT_EDGE_PIXELS } from '../shared/segments/selection.ts';
import { buildSelectionMasks, SelectionError, type SelectionMasks } from '../lib/segments/selectionMask.ts';
import { countInside, featherRegion, growRegion, placeAlpha } from '../lib/segments/selectionRaster.ts';
import { preserveOutsideMask } from '../lib/maskedEditComposite.ts';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prng, texturedRgb } from './_segmentTexture.ts';
import { flatPng, seedSegments, type SeedSegment } from './_segmentSeed.ts';

const options = { excludedFolders: ['segments', '.trash'] };
const sel = (over: Partial<{ source: string; indexes: number[]; invert: boolean; edge: 'narrow' | 'normal' | 'wide' }> = {}) =>
  ({ source: 'source.png', indexes: [0], invert: false, edge: 'normal' as const, ...over });
const alphaOf = async (png: Buffer) => {
  const { data, info } = await sharp(png).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
async function seed(t: test.TestContext, segments: SeedSegment[], size = { width: 400, height: 300 }, frame = size) {
  return seedSegments(t, { source: await flatPng(size.width, size.height), frame, sourceSize: size, segments });
}
const refusal = async (promise: Promise<unknown>, code: string, status: number) => {
  await assert.rejects(promise, (error: unknown) => error instanceof SelectionError && error.code === code && error.status === status, code);
};

test('원본과 같은 크기의 공급자 마스크: 편집 영역은 alpha 0, 나머지는 불투명 검정이고 값은 둘뿐이다', async t => {
  const s = await seed(t, [{ index: 0, name: 'cat', x: 100, y: 80, width: 120, height: 60 }]);
  const masks = await buildSelectionMasks(s.root, sel(), options);
  const rgba = await sharp(masks.providerMask).ensureAlpha().raw().toBuffer();
  assert.deepEqual([masks.width, masks.height], [400, 300]);
  const at = (x: number, y: number) => [...rgba.subarray((y * 400 + x) * 4, (y * 400 + x) * 4 + 4)];
  assert.deepEqual(at(150, 100), [0, 0, 0, 0]);
  assert.deepEqual(at(5, 5), [0, 0, 0, 255]);
  assert.deepEqual(new Set(Array.from({ length: 400 * 300 }, (_, i) => rgba[i * 4 + 3])), new Set([0, 255]));
  assert.deepEqual((await sharp(masks.sourcePng).metadata()).format, 'png');
  assert.deepEqual(masks.names, ['cat']);
  assert.ok(masks.editedFraction > (120 * 60) / (400 * 300) && masks.editedFraction < 0.3);
});

test('프레임보다 큰 원본: 마스크는 원본 크기이고 위치는 비율대로 늘어난다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 100, y: 100, width: 200, height: 100 }], { width: 2048, height: 1024 }, { width: 1024, height: 512 });
  const masks = await buildSelectionMasks(s.root, sel({ edge: 'narrow' }), options);
  assert.deepEqual([masks.width, masks.height], [2048, 1024]);
  const { data } = await alphaOf(masks.providerMask);
  assert.equal(data[300 * 2048 + 400], 0);
  assert.equal(data[300 * 2048 + 100], 255);
  assert.equal(data[900 * 2048 + 400], 255);
  assert.equal(data[(200 - 5) * 2048 + 400], 0, 'grown by about 4 frame px = 8 source px');
  assert.equal(data[(200 - 12) * 2048 + 400], 255);
});

test('EXIF 회전 원본은 회전된 크기로 마스크를 만들고 원본 PNG도 회전해서 준다', async t => {
  const jpeg = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#445566' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const s = await seedSegments(t, { source: jpeg, filename: 'photo.jpeg', frame: { width: 200, height: 300 }, sourceSize: { width: 200, height: 300 },
    segments: [{ index: 0, name: 'a', x: 20, y: 200, width: 60, height: 50 }] });
  const masks = await buildSelectionMasks(s.root, sel({ source: 'photo.jpeg' }), options);
  assert.deepEqual([masks.width, masks.height], [200, 300]);
  const png = await sharp(masks.sourcePng).metadata();
  assert.deepEqual([png.width, png.height], [200, 300]);
  assert.equal((await alphaOf(masks.providerMask)).data[225 * 200 + 40], 0);
});

test('여러 조각은 합집합이고 반전은 그 보집합이다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 40, y: 40, width: 60, height: 60 }, { index: 3, name: 'b', x: 250, y: 150, width: 60, height: 60 }]);
  const both = await alphaOf((await buildSelectionMasks(s.root, sel({ indexes: [3, 0, 3], edge: 'narrow' }), options)).providerMask);
  const inverted = await alphaOf((await buildSelectionMasks(s.root, sel({ indexes: [0, 3], invert: true, edge: 'narrow' }), options)).providerMask);
  assert.deepEqual([both.data[70 * 400 + 70], both.data[180 * 400 + 280], both.data[10 * 400 + 380]], [0, 0, 255]);
  assert.deepEqual([inverted.data[70 * 400 + 70], inverted.data[180 * 400 + 280], inverted.data[10 * 400 + 380]], [255, 255, 0]);
  const masks = await buildSelectionMasks(s.root, sel({ indexes: [3, 0, 3], edge: 'narrow' }), options);
  assert.deepEqual([masks.indexes, masks.names], [[0, 3], ['a', 'b']]);
});

test('가장자리 단계는 단조롭게 커지고 선택 영역을 모두 포함한다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 150, y: 100, width: 80, height: 60 }]);
  const edit = async (edge: 'narrow' | 'normal' | 'wide') => (await alphaOf((await buildSelectionMasks(s.root, sel({ edge }), options)).providerMask)).data;
  const [narrow, normal, wide] = [await edit('narrow'), await edit('normal'), await edit('wide')];
  for (let i = 0; i < narrow.length; i += 1) {
    if (narrow[i] === 0) assert.equal(normal[i], 0);
    if (normal[i] === 0) assert.equal(wide[i], 0);
  }
  const count = (data: Buffer) => data.filter(v => v === 0).length;
  assert.ok(count(narrow) < count(normal) && count(normal) < count(wide));
  assert.ok(count(narrow) >= 80 * 60);
});

test('불변식: 키운 경계에서 페더 폭 + 1 밖은 합성 마스크가 불투명이고 합성 결과가 원본과 바이트까지 같다', async t => {
  const rect = { x: 150, y: 100, width: 80, height: 60 };
  const original = texturedRgb(400, 300, 31);
  const source = await sharp(original.data, { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer();
  const s = await seedSegments(t, { source, frame: { width: 400, height: 300 }, sourceSize: { width: 400, height: 300 }, segments: [{ index: 0, name: 'a', ...rect }] });
  const replacement = await sharp(texturedRgb(400, 300, 32).data, { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer();
  for (const edge of ['narrow', 'normal', 'wide'] as const) {
    const { grow, feather } = SEGMENT_EDGE_PIXELS[edge];
    const masks = await buildSelectionMasks(s.root, sel({ edge }), options);
    const keep = (await alphaOf(masks.compositeMask)).data;
    const reach = grow + feather + 1;
    const out = await sharp(await preserveOutsideMask({ source: masks.sourcePng, result: replacement, mask: masks.compositeMask })).removeAlpha().raw().toBuffer();
    let outside = 0;
    for (let y = 0; y < 300; y += 1) for (let x = 0; x < 400; x += 1) {
      const dx = Math.max(rect.x - x, 0, x - (rect.x + rect.width - 1)), dy = Math.max(rect.y - y, 0, y - (rect.y + rect.height - 1));
      const i = y * 400 + x;
      if (Math.max(dx, dy) >= reach) {
        outside += 1;
        assert.equal(keep[i], 255, `${edge} keep at ${x},${y}`);
        assert.ok(out.subarray(i * 3, i * 3 + 3).equals(original.data.subarray(i * 3, i * 3 + 3)), `${edge} byte at ${x},${y}`);
      }
      if (dx === 0 && dy === 0) assert.equal(keep[i], 0, `${edge} selection is edited at ${x},${y}`);
    }
    assert.ok(outside > 10_000);
  }
});

test('불변식은 프레임보다 큰 원본에서도 프레임 격자 기준으로 지켜진다', async t => {
  const rect = { x: 60, y: 40, width: 50, height: 40 };
  const s = await seed(t, [{ index: 0, name: 'a', ...rect }], { width: 800, height: 600 }, { width: 400, height: 300 });
  for (const edge of ['narrow', 'normal', 'wide'] as const) {
    const { grow, feather } = SEGMENT_EDGE_PIXELS[edge];
    const keep = (await alphaOf((await buildSelectionMasks(s.root, sel({ edge }), options)).compositeMask)).data;
    let outside = 0;
    for (let y = 0; y < 600; y += 1) for (let x = 0; x < 800; x += 1) {
      const fx = (x + 0.5) / 2 - 0.5, fy = (y + 0.5) / 2 - 0.5;
      const dx = Math.max(rect.x - fx, 0, fx - (rect.x + rect.width - 1)), dy = Math.max(rect.y - fy, 0, fy - (rect.y + rect.height - 1));
      if (Math.max(dx, dy) >= grow + feather + 2) { outside += 1; assert.equal(keep[y * 800 + x], 255, `${edge} at ${x},${y}`); }
      if (dx === 0 && dy === 0) assert.equal(keep[y * 800 + x], 0, `${edge} inside at ${x},${y}`);
    }
    assert.ok(outside > 100_000);
  }
});

test('합성 마스크의 가장자리는 부드럽고 공급자 마스크 경계와 같은 자리에 있다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 150, y: 100, width: 80, height: 60 }]);
  const masks = await buildSelectionMasks(s.root, sel(), options);
  const keep = (await alphaOf(masks.compositeMask)).data, hard = (await alphaOf(masks.providerMask)).data;
  const row = 130, values = Array.from({ length: 400 }, (_, x) => keep[row * 400 + x]!);
  assert.ok(values.some(v => v > 0 && v < 255), 'a soft band exists');
  for (let x = 0; x < 400; x += 1) {
    if (hard[row * 400 + x] === 0) assert.ok(keep[row * 400 + x]! <= 128);
    else assert.ok(keep[row * 400 + x]! >= 127);
  }
});

test('선택 밖을 고칠 때 고른 조각은 키우기나 페더로 깎이지 않고 그대로 남는다', async t => {
  // A 30 x 30 piece: the edit's growth (up to 24 frame px) used to cover it whole when the outside was edited.
  const piece = { x: 180, y: 120, width: 30, height: 30 };
  for (const [size, frame, scale] of [[{ width: 400, height: 300 }, { width: 400, height: 300 }, 1], [{ width: 800, height: 600 }, { width: 400, height: 300 }, 2]] as const) {
    const original = texturedRgb(size.width, size.height, 33);
    const source = await sharp(original.data, { raw: { width: size.width, height: size.height, channels: 3 } }).png().toBuffer();
    const s = await seedSegments(t, { source, frame, sourceSize: size, segments: [{ index: 0, name: 'logo', ...piece }] });
    const replacement = await sharp(texturedRgb(size.width, size.height, 34).data, { raw: { width: size.width, height: size.height, channels: 3 } }).png().toBuffer();
    for (const edge of ['narrow', 'normal', 'wide'] as const) {
      const masks = await buildSelectionMasks(s.root, sel({ invert: true, edge }), options);
      const keep = (await alphaOf(masks.compositeMask)).data, hard = (await alphaOf(masks.providerMask)).data;
      const out = await sharp(await preserveOutsideMask({ source: masks.sourcePng, result: replacement, mask: masks.compositeMask })).removeAlpha().raw().toBuffer();
      let inside = 0, edited = 0;
      for (let y = 0; y < size.height; y += 1) for (let x = 0; x < size.width; x += 1) {
        const i = y * size.width + x;
        if (x >= piece.x * scale && x < (piece.x + piece.width) * scale && y >= piece.y * scale && y < (piece.y + piece.height) * scale) {
          inside += 1;
          assert.equal(keep[i], 255, `${edge} x${scale} keeps ${x},${y}`);
          assert.equal(hard[i], 255, `${edge} x${scale} sends no edit area over ${x},${y}`);
          assert.ok(out.subarray(i * 3, i * 3 + 3).equals(original.data.subarray(i * 3, i * 3 + 3)), `${edge} x${scale} byte at ${x},${y}`);
        } else if (keep[i] === 0) edited += 1;
      }
      assert.equal(inside, piece.width * piece.height * scale * scale);
      assert.ok(edited > size.width * size.height * 0.8, `${edge}: the rest is edited`);
    }
  }
});

test('선택 밖 수정에서 가장자리 단계는 조각 둘레의 보존 폭이 되어 편집 영역이 단계가 클수록 작아진다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 150, y: 100, width: 80, height: 60 }]);
  const edit = async (edge: 'narrow' | 'normal' | 'wide') => (await alphaOf((await buildSelectionMasks(s.root, sel({ invert: true, edge }), options)).providerMask)).data.filter(v => v === 0).length;
  const [narrow, normal, wide] = [await edit('narrow'), await edit('normal'), await edit('wide')];
  assert.ok(wide < normal && normal < narrow, `${narrow} ${normal} ${wide}`);
  assert.ok(narrow < 400 * 300 - 80 * 60);
});

test('선택 밖 수정에서 조각이 화면 전체를 덮으면 고칠 곳이 없어 거절한다', async t => {
  const s = await seed(t, [{ index: 0, name: 'all', x: 0, y: 0, width: 400, height: 300 }]);
  await refusal(buildSelectionMasks(s.root, sel({ invert: true }), options), 'SELECTION_EMPTY', 400);
});

test('거절: 휴지통과 조각 폴더는 철자를 바꾸거나 링크를 거쳐도 막는다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 10, y: 10, width: 30, height: 30 }]);
  await mkdir(join(s.root, '.trash'), { recursive: true });
  await writeFile(join(s.root, '.trash', 'old.png'), s.source);
  await symlink(join(s.root, '.trash'), join(s.root, 'viaLink'));
  for (const source of ['.trash/old.png', './.trash/old.png', './/.trash/old.png', '.TRASH/old.png', './segments/x/0.png', 'SEGMENTS/x/0.png', 'viaLink/old.png']) {
    await refusal(buildSelectionMasks(s.root, sel({ source }), options), 'SELECTION_SOURCE_INVALID', 400);
  }
  await mkdir(join(s.root, 'album'), { recursive: true });
  await writeFile(join(s.root, 'album', 'photo.png'), await flatPng(400, 300, '#775533'));
  assert.equal((await buildSelectionMasks(s.root, sel({ source: './album/photo.png' }), options).catch(error => error)).code, 'SEGMENT_NOT_FOUND', 'a folder of the library is still a source');
});

test('같은 선택은 같은 바이트를 만든다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 150, y: 100, width: 80, height: 60 }]);
  const a = await buildSelectionMasks(s.root, sel(), options), b = await buildSelectionMasks(s.root, sel(), options);
  for (const key of ['sourcePng', 'providerMask', 'compositeMask'] as const) assert.ok((a as SelectionMasks)[key].equals((b as SelectionMasks)[key]), key);
});

test('거절: 모두 마스크를 만들기 전에 정해진 코드로 끝난다', async t => {
  const s = await seed(t, [{ index: 0, name: 'a', x: 10, y: 10, width: 30, height: 30 }, { index: 1, name: 'ghost', x: 0, y: 0, width: 5, height: 5, alpha: 0 },
    { index: 2, name: 'lost', x: 0, y: 0, width: 5, height: 5, place: null }]);
  await refusal(buildSelectionMasks(s.root, sel({ indexes: [] }), options), 'SELECTION_EMPTY', 400);
  await refusal(buildSelectionMasks(s.root, sel({ indexes: [1] }), options), 'SELECTION_EMPTY', 400);
  await refusal(buildSelectionMasks(s.root, sel({ indexes: [9] }), options), 'SEGMENT_NOT_FOUND', 404);
  await refusal(buildSelectionMasks(s.root, sel({ indexes: [0, 2] }), options), 'SEGMENT_NOT_PLACED', 409);
  await refusal(buildSelectionMasks(s.root, sel({ source: '../x.png' }), options), 'SELECTION_SOURCE_INVALID', 400);
  await refusal(buildSelectionMasks(s.root, sel({ source: 'missing.png' }), options), 'SELECTION_SOURCE_NOT_FOUND', 404);
  await refusal(buildSelectionMasks(s.root, sel({ source: 'segments/x/0.png' }), options), 'SELECTION_SOURCE_INVALID', 400);
  await refusal(buildSelectionMasks(s.root, sel({ source: '.trash/old.png' }), options), 'SELECTION_SOURCE_INVALID', 400);
});

test('거절: 위치 정보가 없는 예전 manifest와 조각이 없는 이미지', async t => {
  const old = await seedSegments(t, { source: await flatPng(100, 100), frame: { width: 100, height: 100 }, sourceSize: { width: 100, height: 100 }, version: 1,
    segments: [{ index: 0, name: 'a', x: 0, y: 0, width: 20, height: 20 }] });
  await refusal(buildSelectionMasks(old.root, sel(), options), 'SEGMENT_NOT_PLACED', 409);
  const none = await seed(t, []);
  await refusal(buildSelectionMasks(none.root, sel({ indexes: [0] }), options), 'SEGMENT_NOT_FOUND', 404);
});

test('거절: 합성 한도를 넘는 원본은 공급자 호출 전에 막는다', async t => {
  const big = await seedSegments(t, { source: await flatPng(4097, 4096), frame: { width: 1024, height: 1024 }, sourceSize: { width: 4097, height: 4096 },
    segments: [{ index: 0, name: 'a', x: 0, y: 0, width: 10, height: 10 }] });
  await refusal(buildSelectionMasks(big.root, sel(), options), 'SELECTION_SOURCE_TOO_LARGE', 400);
});

test('growRegion은 지름 안의 점을 정확히 채우고 입력을 잃지 않으며 반지름에 단조롭다', () => {
  const w = 40, h = 30, random = prng(5), region = new Uint8Array(w * h);
  for (let i = 0; i < 6; i += 1) placeAlpha(region, w, h, new Uint8Array(9).fill(255), 3, 3, Math.floor(random() * 37), Math.floor(random() * 27));
  const grown = [0, 2, 5, 9].map(r => growRegion(region, w, h, r));
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const i = y * w + x;
    let nearest = Infinity;
    for (let j = 0; j < w * h; j += 1) if (region[j]! >= 128) nearest = Math.min(nearest, (x - (j % w)) ** 2 + (y - Math.floor(j / w)) ** 2);
    [0, 2, 5, 9].forEach((r, k) => assert.equal(grown[k]![i], nearest <= r * r ? 255 : 0, `r=${r} at ${x},${y}`));
  }
});

test('featherRegion은 반지름 밖에서 정확히 0이고 안쪽에서 단조롭게 줄어든다', () => {
  const w = 60, h = 40, region = new Uint8Array(w * h);
  placeAlpha(region, w, h, new Uint8Array(400).fill(255), 20, 20, 20, 10);
  for (const radius of [2, 4, 8]) {
    const soft = featherRegion(region, w, h, radius);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const dx = Math.max(20 - x, 0, x - 39), dy = Math.max(10 - y, 0, y - 29);
      if (Math.max(dx, dy) > radius) assert.equal(soft[y * w + x], 0, `r=${radius} at ${x},${y}`);
    }
    assert.equal(soft[20 * w + 30], 255);
    assert.ok(soft[20 * w + 19]! > 0 && soft[20 * w + 19]! < 255);
  }
  assert.equal(countInside(featherRegion(new Uint8Array(w * h).fill(255), w, h, 8)), w * h, 'a full map stays full at the border');
});
