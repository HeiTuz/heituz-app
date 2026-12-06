import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getProviderSurfaceSupport } from '../lib/providers/derive.ts';
import { deriveProviderIds } from '../lib/providers/derive.ts';
import {
  buildSegmentSelection, composeSelectionPrompt, DEFAULT_SEGMENT_EDGE, estimateEditedShare, isPlacedSegment, isSelectionRefusal, SEGMENT_EDGE_PIXELS,
  SEGMENT_EDGES, segmentEditMode, segmentsNeedLocating, selectionPromptHint, SELECTION_REFUSALS,
} from '../shared/segments/selection.ts';

test('가장자리 표: 세 단계가 단조롭고 키우기는 페더보다 2 이상 크다', () => {
  assert.deepEqual(SEGMENT_EDGES, ['narrow', 'normal', 'wide']);
  assert.equal(DEFAULT_SEGMENT_EDGE, 'normal');
  const rows = SEGMENT_EDGES.map(edge => SEGMENT_EDGE_PIXELS[edge]);
  rows.forEach(row => { assert.ok(row.grow >= row.feather + 2); assert.equal(row.feather % 2, 0, 'the feather support is exact for even radii'); });
  assert.ok(rows[0]!.grow < rows[1]!.grow && rows[1]!.grow < rows[2]!.grow);
  assert.ok(rows[0]!.feather < rows[1]!.feather && rows[1]!.feather < rows[2]!.feather);
  assert.deepEqual(SEGMENT_EDGE_PIXELS.normal, { grow: 8, feather: 4 });
});

test('레인 모드: 마스크를 받는 레인은 mask, 마스크 없이 편집하는 레인은 composite, 편집을 못 하면 null', () => {
  assert.equal(segmentEditMode({ supported: true, mask: true }), 'mask');
  assert.equal(segmentEditMode({ supported: true, mask: false }), 'composite');
  assert.equal(segmentEditMode({ supported: false, mask: false }), null);
  assert.equal(segmentEditMode(null), null);
  const modes = Object.fromEntries(deriveProviderIds().map(id => [id, segmentEditMode(getProviderSurfaceSupport(id, 'edit'))]));
  assert.deepEqual([modes.oauth, modes.api, modes.grok, modes['grok-api']], ['mask', 'mask', 'composite', 'composite']);
  for (const id of ['fal', 'kie', 'nai']) assert.equal(modes[id], null, id);
});

test('프롬프트 힌트: 고른 이름만 한 번씩, 위험한 글자 없이, 길이는 제한하고 반전은 다른 문장이다', () => {
  assert.equal(selectionPromptHint([], false), '');
  assert.equal(selectionPromptHint(['  ', '\n'], false), '');
  const inside = selectionPromptHint(['nose', 'ears', 'nose'], false), outside = selectionPromptHint(['nose', 'ears'], true);
  assert.equal(inside.split('nose').length - 1, 1, 'a repeated name is listed once');
  assert.ok(inside.includes('nose') && inside.includes('ears'));
  assert.notEqual(inside, outside);
  const dirty = selectionPromptHint(['a"b\n`c`\\d'], false);
  assert.ok(!/["`\\\n]/.test(dirty), 'no quote, backtick, backslash or newline gets through');
  const many = selectionPromptHint(Array.from({ length: 12 }, (_, i) => `part${i}`), false);
  assert.ok(many.includes('part7') && !many.includes('part8') && many.includes('4'), 'eight names, then the count of the rest');
  assert.ok(selectionPromptHint(['x'.repeat(500)], false).length < 250);
});

test('프롬프트 조립: 지시가 앞에 그대로 오고 힌트는 한 줄 띄워 붙으며, 힌트가 없으면 지시만 남는다', () => {
  const hint = selectionPromptHint(['nose'], false);
  assert.equal(composeSelectionPrompt('  make it blue ', ['nose'], false), `make it blue\n\n${hint}`);
  assert.equal(composeSelectionPrompt('make it blue', [], false), 'make it blue');
  assert.equal(composeSelectionPrompt('', ['nose'], true), selectionPromptHint(['nose'], true));
});

test('선택 요청 만들기: 인덱스는 정렬·중복 제거, 모르는 가장자리는 기본값, invert는 true일 때만', () => {
  assert.deepEqual(buildSegmentSelection({ source: 'a.png', indexes: [3, 1, 3] }), { source: 'a.png', indexes: [1, 3], invert: false, edge: 'normal' });
  assert.deepEqual(buildSegmentSelection({ source: 'a.png', indexes: [0], invert: true, edge: 'wide' }), { source: 'a.png', indexes: [0], invert: true, edge: 'wide' });
  assert.equal(buildSegmentSelection({ source: 'a.png', indexes: [0], edge: 'huge' }).edge, 'normal');
});

test('예상 면적은 0..1로 자르고 반전하면 보집합이다', () => {
  assert.equal(estimateEditedShare([{ areaRatio: 0.1 }, { areaRatio: 0.13 }, {}], false), 0.23);
  assert.equal(estimateEditedShare([{ areaRatio: 0.7 }, { areaRatio: 0.7 }], false), 1);
  assert.equal(estimateEditedShare([{ areaRatio: 0.25 }], true), 0.75);
  assert.equal(estimateEditedShare([], false), 0);
});

test('위치 상태 판정과 거절 코드', () => {
  assert.equal(isPlacedSegment({ place: { x: 1, y: 2 } }), true);
  assert.equal(isPlacedSegment({ place: null }), false);
  assert.equal(isPlacedSegment({}), false);
  assert.equal(segmentsNeedLocating({}), true);
  assert.equal(segmentsNeedLocating({ placementVersion: 1 }), false);
  assert.equal(isSelectionRefusal('SEGMENT_NOT_PLACED'), true);
  assert.equal(isSelectionRefusal('SELECTION_COMPOSITE_FAILED'), false);
  assert.equal(isSelectionRefusal(undefined), false);
  assert.equal(SELECTION_REFUSALS.SEGMENT_NOT_PLACED, 409);
});

test('서버가 실제로 내는 거절 코드는 모두 표에 있다', () => {
  const sources = ['lib/segments/selectionMask.ts', 'lib/engine/classic/selectionEdit.ts', 'routes/edit.ts']
    .map(path => readFileSync(join(import.meta.dirname, '..', path), 'utf8')).join('\n');
  const used = new Set([...sources.matchAll(/(?:SelectionError\(|code: )["'](SELECTION_[A-Z_]+|SEGMENT_NOT_[A-Z]+)["']/g)].map(match => match[1]));
  used.delete('SELECTION_COMPOSITE_FAILED');
  assert.ok(used.size >= 8);
  for (const code of used) assert.ok(isSelectionRefusal(code), code);
});
