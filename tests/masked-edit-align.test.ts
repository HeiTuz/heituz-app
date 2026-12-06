import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { alignResult, ALIGN_DOUBTFUL_BELOW } from '../lib/maskedEditAlign.ts';
import { containGeometry, preserveOutsideMask } from '../lib/maskedEditComposite.ts';
import { flatRgb, texturedRgb, type RawImage } from './_segmentTexture.ts';

const W = 400, H = 300;
const source = texturedRgb(W, H, 51);
const png = (image: RawImage) => sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).png().toBuffer();
/** Opaque everywhere except a hole in the middle: alpha 255 = keep. */
async function keepMask(hole = { x: 150, y: 100, width: 100, height: 100 }): Promise<Buffer> {
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const inside = x >= hole.x && x < hole.x + hole.width && y >= hole.y && y < hole.y + hole.height;
    rgba[(y * W + x) * 4 + 3] = inside ? 0 : 255;
  }
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}
/** The source with a different picture in the hole, so the kept area still matches. */
function edited(): RawImage {
  const other = texturedRgb(W, H, 52), out = { ...source, data: Buffer.from(source.data) };
  for (let y = 100; y < 200; y += 1) other.data.copy(out.data, (y * W + 150) * 3, (y * W + 150) * 3, (y * W + 250) * 3);
  return out;
}

test('같은 모양의 결과는 늘림 매핑 그대로이고 탐색하지 않는다', async () => {
  const a = await alignResult({ source: await png(source), result: await png(edited()), keepMask: await keepMask() });
  assert.deepEqual([a.mapping, a.searched, a.doubtful], ['fill', false, false]);
  assert.ok(a.score! > 0.95);
});

test('위아래에 띠를 붙인 정사각형 결과는 cover로 맞춘다', async () => {
  const square = await sharp(await png(edited())).extend({ top: 50, bottom: 50, extendWith: 'copy' }).png().toBuffer();
  const a = await alignResult({ source: await png(source), result: square, keepMask: await keepMask() });
  assert.deepEqual([a.mapping, a.searched, a.doubtful], ['cover', true, false]);
  assert.ok(a.score! > 0.9);
});

test('가운데만 잘라낸 정사각형 결과는 contain으로 맞춘다', async () => {
  const cropped = await sharp(await png(edited())).extract({ left: 50, top: 0, width: 300, height: 300 }).png().toBuffer();
  const a = await alignResult({ source: await png(source), result: cropped, keepMask: await keepMask() });
  assert.deepEqual([a.mapping, a.searched, a.doubtful], ['contain', true, false]);
});

test('찌그러뜨린 결과는 fill을 고른다', async () => {
  const squeezed = await sharp(await png(edited())).resize(300, 300, { fit: 'fill' }).png().toBuffer();
  const a = await alignResult({ source: await png(source), result: squeezed, keepMask: await keepMask() });
  assert.deepEqual([a.mapping, a.searched, a.doubtful], ['fill', true, false]);
});

test('유지 영역이 닮지 않은 결과, 평평한 그림, 유지 영역이 없는 마스크는 의심으로 표시한다', async () => {
  const unrelated = await alignResult({ source: await png(source), result: await png(texturedRgb(W, H, 53)), keepMask: await keepMask() });
  assert.equal(unrelated.doubtful, true);
  assert.ok(unrelated.score === null || unrelated.score < ALIGN_DOUBTFUL_BELOW);
  const flat = await alignResult({ source: await png(flatRgb(W, H)), result: await png(flatRgb(W, H, 90)), keepMask: await keepMask() });
  assert.deepEqual([flat.score, flat.doubtful], [null, true]);
  const nothingKept = await alignResult({ source: await png(source), result: await png(edited()), keepMask: await keepMask({ x: 0, y: 0, width: W, height: H }) });
  assert.deepEqual([nothingKept.score, nothingKept.doubtful], [null, true]);
});

test('합성 매핑: cover와 contain은 정렬 검사가 가정한 자리에 결과를 놓는다', async () => {
  const keep = await keepMask(), result = edited(), original = await png(source);
  const square = await sharp(await png(result)).extend({ top: 50, bottom: 50, extendWith: 'copy' }).png().toBuffer();
  const viaCover = await sharp(await preserveOutsideMask({ source: original, result: square, mask: keep, mapping: 'cover' })).removeAlpha().raw().toBuffer();
  const direct = await sharp(await preserveOutsideMask({ source: original, result: await png(result), mask: keep })).removeAlpha().raw().toBuffer();
  assert.ok(viaCover.equals(direct), 'a letterboxed answer lands exactly where the plain one does');
  const cropped = await sharp(await png(result)).extract({ left: 50, top: 0, width: 300, height: 300 }).png().toBuffer();
  const viaContain = await sharp(await preserveOutsideMask({ source: original, result: cropped, mask: await keepMask({ x: 100, y: 100, width: 100, height: 100 }), mapping: 'contain' })).removeAlpha().raw().toBuffer();
  const i = (150 * W + 150) * 3;
  assert.ok(viaContain.subarray(i, i + 3).equals(result.data.subarray(i, i + 3)), 'the cropped answer fills the middle of the frame');
  assert.deepEqual(containGeometry({ width: 300, height: 300 }, { width: W, height: H }), { width: 300, height: 300, left: 50, top: 0, right: 50, bottom: 0 });
  assert.deepEqual(containGeometry({ width: 100, height: 100 }, { width: 10, height: 40 }), { width: 10, height: 10, left: 0, top: 15, right: 0, bottom: 15 });
});
