import assert from 'node:assert/strict';
import test from 'node:test';
import { BEAUTY_SAMPLE_URIS, beautySampleFor } from './beautySamples';

test('beautySampleFor는 다듬기와 메이크업 조합에 맞는 시험 견본을 반환한다', () => {
  assert.equal(beautySampleFor('original', 'keep').key, 'none');
  assert.equal(beautySampleFor('natural', 'remove').key, 'bare');
  assert.equal(beautySampleFor('natural', 'keep').key, 'r1');
  assert.equal(beautySampleFor('natural', 'add').key, 'r1');
  assert.equal(beautySampleFor('pretty', 'keep').key, 'r2');
  for (const key of ['none', 'bare', 'r1', 'r2'] as const) {
    assert.ok(BEAUTY_SAMPLE_URIS[key].startsWith('data:image/jpeg;base64,'));
  }
});
