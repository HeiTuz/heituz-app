import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { locateCrop } from '../lib/segments/locate.ts';
import { placeSegment, segmentFrame } from '../lib/segments/placement.ts';
import { buildSelectionMasks } from '../lib/segments/selectionMask.ts';
import { alphaGridFromRgba, type AlphaGrid } from '../ui/src/lib/segmentAlpha.ts';
import { selectionCoverage } from '../ui/src/lib/segmentCoverage.ts';
import { hitStack, type PlacedSegmentItem } from '../ui/src/lib/segmentSelection.ts';
import { texturedRgb } from './_segmentTexture.ts';
import { flatPng, seedSegments } from './_segmentSeed.ts';

/**
 * 2026-11-13 실호출 검증(L1)의 오프라인 재현. `fixtures/segment-live-20261113/ui-text`는 KIE segment-map이 실제로 돌려준 조각 5개와
 * 그때 서버가 적은 manifest다. 공급자를 부르지 않는다. 산문이 아니라 측정으로 고정하는 것: 실제 조각이 위치 찾기를 통과하고,
 * 서로 품은 조각이 선택 쪽에서 두 번 세어지지 않는 것.
 */
const DIR = new URL('./fixtures/segment-live-20261113/ui-text/', import.meta.url);
interface StoredPiece { index: number; name: string; file: string; width: number; height: number; areaRatio: number; place: { x: number; y: number; method: string; score: number } }
interface StoredManifest { segments: StoredPiece[]; frame: { width: number; height: number }; source: { width: number; height: number } }
const stored = async (): Promise<StoredManifest> => JSON.parse(await readFile(new URL('manifest.json', DIR), 'utf8')) as StoredManifest;
const noYield = async () => {};

test('실제 KIE 조각 5개: 원본에서 프레임을 다시 만들면 전부 기록된 위치에 정확 일치로 놓인다', async () => {
  const manifest = await stored(), frame = await segmentFrame(await readFile(new URL('source.png', DIR)));
  assert.deepEqual([frame.width, frame.height], [manifest.frame.width, manifest.frame.height]);
  assert.deepEqual([frame.source.width, frame.source.height], [manifest.source.width, manifest.source.height]);
  for (const piece of manifest.segments) {
    const placement = await placeSegment(frame, await readFile(new URL(piece.file, DIR)));
    assert.ok(placement.place, `${piece.name} ${piece.index}: ${placement.reason ?? 'placed'}`);
    assert.deepEqual([placement.place.x, placement.place.y, placement.place.method], [piece.place.x, piece.place.y, 'exact'], `${piece.name} ${piece.index}`);
    assert.equal(placement.areaRatio, piece.areaRatio, `${piece.name} ${piece.index} area`);
  }
});

const gridOfPng = async (png: Buffer): Promise<AlphaGrid> => {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return alphaGridFromRgba(new Uint8Array(data), info.width, info.height);
};

test('실제 조각을 화면 쪽 함수에 넣으면: 프레임을 덮는 합집합은 측정값과 맞고, 사이드바 안의 이미지 조각은 누르면 먼저 나온다', async () => {
  const manifest = await stored(), frame = manifest.frame;
  const items: PlacedSegmentItem[] = manifest.segments.map(s => ({ index: s.index, name: s.name, file: s.file, url: `/x/${s.file}`, width: s.width, height: s.height,
    areaRatio: s.areaRatio, place: { x: s.place.x, y: s.place.y } }));
  const entries = await Promise.all(items.map(async item => ({ item, grid: await gridOfPng(await readFile(new URL(item.file, DIR))) })));
  const covered = selectionCoverage(items, frame, new Map(entries.map(e => [e.item.index, e.grid])));
  // 서버 측정(L1 summary): 덮인 프레임 비율 0.5612. 128칸 격자 추정이라 조금 다르다.
  assert.ok(covered !== null && Math.abs(covered - 0.5612) < 0.02, `coverage ${covered}`);
  const sum = items.reduce((a, b) => a + (b.areaRatio ?? 0), 0);
  assert.ok(sum > covered, `the listed shares add up to ${sum.toFixed(3)} because the second sidebar holds the gradient image; the union is ${covered.toFixed(3)}`);
  const stack = hitStack({ u: 395 / frame.width, v: 160 / frame.height }, frame, entries).map(item => item.index);
  assert.equal(stack[0], 3, 'the gradient image is the smallest piece under the point');
  assert.ok(stack.includes(1), 'and the sidebar that holds it is still under it');
});

// ---- 합성: 실측에서 본 두 상황 -------------------------------------------------------------------------------------------------

test('앵커가 8개 미만인 가는 조각(실측의 흰 코트 선 4개 앵커)은 정확 경로를 건너뛰고 근사 경로로 제 위치를 찾는다', async () => {
  const frame = texturedRgb(320, 240, 21), [x, y, w, h] = [100, 70, 120, 80] as const;
  const crop = (rows: readonly number[]) => {
    const data = Buffer.alloc(w * h * 4);
    for (const row of rows) for (let j = row; j < row + 4; j += 1) for (let i = 0; i < w; i += 1) {
      const o = (j * w + i) * 4, f = ((y + j) * frame.width + x + i) * 3;
      data[o] = frame.data[f]!; data[o + 1] = frame.data[f + 1]!; data[o + 2] = frame.data[f + 2]!; data[o + 3] = 255;
    }
    return { width: w, height: h, data };
  };
  // 격자 4x4의 한 줄에만 걸리는 띠: 앵커가 칸 수(4)만큼뿐이다.
  const thin = await locateCrop(frame, crop([28]), { yieldToLoop: noYield });
  assert.ok(thin.ok, 'the thin band is placed');
  assert.deepEqual([thin.place.x, thin.place.y, thin.place.method], [x, y, 'approx']);
  // 같은 띠를 네 줄에 걸치면 앵커가 16칸 중 8칸 이상이라 정확 경로가 답한다.
  const spread = await locateCrop(frame, crop([4, 24, 44, 64]), { yieldToLoop: noYield });
  assert.ok(spread.ok);
  assert.deepEqual([spread.place.x, spread.place.y, spread.place.method], [x, y, 'exact']);
});

test('거의 같은 조각 둘(실측의 green/blue court, IoU 0.99)을 함께 골라도 합집합은 한 번만 센다', async t => {
  const size = { width: 400, height: 300 };
  const s = await seedSegments(t, { source: await flatPng(size.width, size.height), frame: size, sourceSize: size, segments: [
    { index: 0, name: 'green court surface', x: 40, y: 60, width: 300, height: 200 },
    { index: 1, name: 'blue court surface', x: 41, y: 60, width: 299, height: 200 },
  ] });
  const opts = { excludedFolders: ['segments', '.trash'] };
  const pick = (indexes: number[]) => buildSelectionMasks(s.root, { source: s.filename, indexes, invert: false, edge: 'normal' }, opts);
  const [one, both] = [await pick([0]), await pick([0, 1])];
  assert.ok(both.editedFraction >= one.editedFraction, 'a second piece never shrinks the area');
  assert.ok(both.editedFraction - one.editedFraction < 0.01, `${one.editedFraction} -> ${both.editedFraction}: counted once, not twice`);
  assert.ok(both.editedFraction < one.editedFraction * 1.05);
  // 화면의 확인 줄도 같은 방식이다.
  const solid = alphaGridFromRgba(new Uint8Array(10 * 10 * 4).fill(255), 10, 10);
  const items: PlacedSegmentItem[] = [
    { index: 0, name: 'green court surface', file: '0.png', url: '/x/0.png', width: 300, height: 200, areaRatio: 0.5, place: { x: 40, y: 60 } },
    { index: 1, name: 'blue court surface', file: '1.png', url: '/x/1.png', width: 299, height: 200, areaRatio: 0.5, place: { x: 41, y: 60 } },
  ];
  const grids = new Map([[0, solid], [1, solid]]);
  const one100 = selectionCoverage([items[0]!], size, grids)!, both100 = selectionCoverage(items, size, grids)!;
  assert.ok(Math.abs(both100 - one100) < 0.01, `${one100} vs ${both100}`);
});
