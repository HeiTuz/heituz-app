import test from 'node:test';
import assert from 'node:assert/strict';
import { locateCrop, type LocateResult, type SegmentPlace } from '../lib/segments/locate.ts';
import { ellipseCrop, flatRgb, prng, texturedRgb, tiledRgb, viaJpeg, type RawImage } from './_segmentTexture.ts';

const noYield = async () => {};
const placeOf = (result: LocateResult): SegmentPlace | undefined => ('place' in result ? result.place : undefined);
const where = (result: LocateResult) => ('place' in result ? [result.place.x, result.place.y, result.place.method] : (result as { reason: string }).reason);

test('정확 경로: 같은 프레임에서 잘라낸 조각은 정확 일치 위치로 돌아온다', async () => {
  const frame = texturedRgb(320, 240, 1);
  for (const [x, y, w, h] of [[37, 52, 60, 44], [0, 0, 40, 40], [260, 196, 60, 44], [101, 7, 33, 90]] as const) {
    const result = await locateCrop(frame, ellipseCrop(frame, x, y, w, h), { yieldToLoop: noYield });
    assert.deepEqual(where(result), [x, y, 'exact']);
    assert.ok(placeOf(result)!.score >= 0.99);
  }
});

test('투명부 RGB를 지워도 같은 위치를 찾는다', async () => {
  const frame = texturedRgb(320, 240, 2);
  const result = await locateCrop(frame, ellipseCrop(frame, 150, 80, 70, 70, { zeroHidden: true }), { yieldToLoop: noYield });
  assert.deepEqual(where(result), [150, 80, 'exact']);
});

test('근사 경로: 전송 JPEG와 다른 재인코딩 프레임에서도 같은 위치를 찾는다', async () => {
  const original = texturedRgb(320, 240, 3), recoded = await viaJpeg(original, 70);
  for (const [x, y] of [[40, 30], [200, 150], [111, 99]] as const) {
    const result = await locateCrop(recoded, ellipseCrop(original, x, y, 64, 48), { yieldToLoop: noYield });
    assert.deepEqual(where(result), [x, y, 'approx']);
    assert.ok(placeOf(result)!.score >= 0.6 && placeOf(result)!.score <= 1);
  }
});

test('불투명부 30%가 다른 내용으로 바뀌어도 근사로 찾고, 흩어진 5% 변조는 그대로 찾는다', async () => {
  const frame = texturedRgb(320, 240, 4), crop = ellipseCrop(frame, 90, 60, 80, 70), random = prng(99);
  const block = Buffer.from(crop.data);
  for (let j = 0; j < crop.height; j += 1) for (let i = 0; i < Math.floor(crop.width * 0.3); i += 1) {
    const o = (j * crop.width + i) * 4;
    if (block[o + 3]! >= 128) { block[o] = 255 - block[o]!; block[o + 1] = 255 - block[o + 1]!; block[o + 2] = 255 - block[o + 2]!; }
  }
  const changed = await locateCrop(frame, { ...crop, data: block }, { yieldToLoop: noYield });
  assert.deepEqual(where(changed), [90, 60, 'approx']);
  const speckled = Buffer.from(crop.data);
  for (let p = 0; p < crop.width * crop.height; p += 1) if (speckled[p * 4 + 3]! >= 128 && random() < 0.05) speckled[p * 4] = 255 - speckled[p * 4]!;
  assert.equal((await locateCrop(frame, { ...crop, data: speckled }, { yieldToLoop: noYield })).ok, true);
  assert.deepEqual((where(await locateCrop(frame, { ...crop, data: speckled }, { yieldToLoop: noYield })) as unknown[]).slice(0, 2), [90, 60]);
});

test('평평한 이미지와 반복 무늬 위의 조각은 추측하지 않고 ambiguous로 끝난다', async () => {
  const flat = flatRgb(200, 150);
  assert.deepEqual(where(await locateCrop(flat, ellipseCrop(flat, 50, 40, 40, 40), { yieldToLoop: noYield })), 'ambiguous');
  const tiled = tiledRgb(192, 96, 32, 5);
  assert.deepEqual(where(await locateCrop(tiled, ellipseCrop(tiled, 40, 20, 24, 24), { yieldToLoop: noYield })), 'ambiguous');
  const bigTiled = tiledRgb(320, 240, 16, 6);
  assert.deepEqual(where(await locateCrop(bigTiled, ellipseCrop(bigTiled, 40, 20, 24, 24), { yieldToLoop: noYield })), 'ambiguous');
});

test('프레임에 없는 내용은 no-match, 프레임보다 큰 조각은 too-large, 투명한 조각은 empty', async () => {
  const frame = texturedRgb(200, 150, 7), other = texturedRgb(200, 150, 8);
  assert.deepEqual(where(await locateCrop(frame, ellipseCrop(other, 30, 20, 50, 50), { yieldToLoop: noYield })), 'no-match');
  const bigger: RawImage = { width: 210, height: 40, channels: 4, data: Buffer.alloc(210 * 40 * 4, 255) };
  assert.deepEqual(where(await locateCrop(frame, bigger, { yieldToLoop: noYield })), 'too-large');
  const clear: RawImage = { width: 30, height: 30, channels: 4, data: Buffer.alloc(30 * 30 * 4) };
  assert.deepEqual(where(await locateCrop(frame, clear, { yieldToLoop: noYield })), 'empty');
  await assert.rejects(locateCrop(frame, { width: 30, height: 30, data: Buffer.alloc(10) }), /smaller than its dimensions/);
});

test('조각이 프레임 전체인 경우와 아주 작은 조각도 처리한다', async () => {
  const frame = texturedRgb(96, 64, 9), whole = ellipseCrop(frame, 0, 0, 96, 64);
  assert.deepEqual(where(await locateCrop(frame, whole, { yieldToLoop: noYield })), [0, 0, 'exact']);
  const tiny = await locateCrop(frame, ellipseCrop(frame, 20, 10, 6, 6), { yieldToLoop: noYield });
  assert.equal(placeOf(tiny)?.x, 20);
});

test('긴 작업은 이벤트 루프에 양보하고, 양보 방식은 결과를 바꾸지 않는다', async () => {
  const frame = texturedRgb(320, 240, 10), crop = ellipseCrop(frame, 120, 90, 60, 50);
  let yields = 0;
  const counted = await locateCrop(frame, crop, { yieldToLoop: async () => { yields += 1; } });
  assert.ok(yields >= 6, `yielded ${yields} times`);
  assert.deepEqual(await locateCrop(frame, crop), counted);
  let approxYields = 0;
  await locateCrop(await viaJpeg(frame, 70), crop, { yieldToLoop: async () => { approxYields += 1; } });
  assert.ok(approxYields >= 6, `approx yielded ${approxYields} times`);
});

test('같은 입력은 같은 결과를 낸다', async () => {
  const frame = texturedRgb(320, 240, 11), recoded = await viaJpeg(frame, 60), crop = ellipseCrop(frame, 77, 66, 50, 50);
  assert.deepEqual(await locateCrop(recoded, crop, { yieldToLoop: noYield }), await locateCrop(recoded, crop, { yieldToLoop: noYield }));
});
