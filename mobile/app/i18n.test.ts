import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALL_LOCALES,
  DICTIONARY,
  LOCALE_OPTIONS,
  MESSAGES,
  TRANSLATION_KEYS,
  formatNumber,
  isRtlLocale,
  pickDeviceLocale,
  resolveLocale,
  translate,
} from './i18nCore';

function extractPlaceholders(template: string): string[] {
  const tokens = new Set<string>();
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    tokens.add(match[1]);
  }
  return [...tokens].sort();
}

test('resolveLocale auto-detects only ko, ja, en and defaults others to en', () => {
  assert.equal(resolveLocale('auto', 'ko-KR'), 'ko');
  assert.equal(resolveLocale('auto', 'ko_KR'), 'ko');
  assert.equal(resolveLocale('auto', 'ja-JP'), 'ja');
  assert.equal(resolveLocale('auto', 'en-GB'), 'en');
  assert.equal(resolveLocale('auto', 'en-US'), 'en');
  assert.equal(resolveLocale('auto', 'es-ES'), 'en');
  assert.equal(resolveLocale('auto', 'ar-SA'), 'en');
  assert.equal(resolveLocale('auto', 'fr-FR'), 'en');
  assert.equal(resolveLocale('auto', 'zh-CN'), 'en');
  assert.equal(resolveLocale('auto', ''), 'en');
  assert.equal(resolveLocale('auto', null), 'en');
  assert.equal(resolveLocale('auto', undefined), 'en');
});

test('resolveLocale honors manual locale overrides', () => {
  assert.equal(resolveLocale('es', 'ko-KR'), 'es');
  assert.equal(resolveLocale('ar', 'ja-JP'), 'ar');
  assert.equal(resolveLocale('ko', 'en-US'), 'ko');
  assert.equal(resolveLocale('ja', 'en-US'), 'ja');
  assert.equal(resolveLocale('en', 'ko-KR'), 'en');
});

test('isRtlLocale returns true only for ar', () => {
  assert.equal(isRtlLocale('ar'), true);
  assert.equal(isRtlLocale('en'), false);
  assert.equal(isRtlLocale('ko'), false);
  assert.equal(isRtlLocale('ja'), false);
  assert.equal(isRtlLocale('es'), false);
});

test('all 5 locales provide non-empty strings for every translation key', () => {
  assert.equal(LOCALE_OPTIONS.length, 6);
  assert.equal(MESSAGES, DICTIONARY);
  assert.ok(TRANSLATION_KEYS.length >= 300, `expected comprehensive keyset, got ${TRANSLATION_KEYS.length}`);
  for (const locale of ALL_LOCALES) {
    const dict = DICTIONARY[locale];
    assert.equal(Object.keys(dict).length, TRANSLATION_KEYS.length, `${locale} key count mismatch`);
    for (const key of TRANSLATION_KEYS) {
      const value = translate(locale, key);
      assert.equal(typeof value, 'string', `${locale}.${key} should be a string`);
      assert.ok(value.trim().length > 0, `${locale}.${key} should not be empty`);
      assert.equal(dict[key], value);
    }
  }
});

test('every placeholder in en matches ko, ja, es, and ar for every key', () => {
  let parameterizedCount = 0;
  for (const key of TRANSLATION_KEYS) {
    const expected = extractPlaceholders(DICTIONARY.en[key]);
    if (expected.length > 0) parameterizedCount += 1;
    for (const locale of ALL_LOCALES) {
      const actual = extractPlaceholders(DICTIONARY[locale][key]);
      assert.deepEqual(
        actual,
        expected,
        `placeholder mismatch for ${locale}.${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  }
  assert.ok(parameterizedCount >= 30, `expected at least 30 parameterized keys, got ${parameterizedCount}`);
});

test('translate interpolates params across all 5 locales and preserves missing tokens', () => {
  assert.equal(translate('en', 'profile.defaultName', { n: 2 }), 'Person 2');
  assert.equal(translate('ko', 'profile.defaultName', { n: 2 }), '인물 2');
  assert.equal(translate('ja', 'profile.defaultName', { n: 2 }), '人物 2');
  assert.equal(translate('es', 'profile.defaultName', { n: 2 }), 'Persona 2');
  assert.equal(translate('ar', 'profile.defaultName', { n: 2 }), 'شخص 2');

  assert.equal(
    translate('en', 'quote.receipt', { used: 0, after: 120 }),
    'Done · Used 0 credits · Balance 120',
  );
  assert.equal(
    translate('ko', 'profile.summary', { shots: 3, people: 2, body: translate('ko', 'profile.yes') }),
    '촬영 컷 3장 · 등록 인물 2명 · 확정 체형 있음',
  );
  assert.equal(translate('en', 'profile.listTitle', {}), 'Registered People ({count})');
  assert.equal(translate('en', 'quote.costBalance', { price: 8 }), 'Cost 8 credits · Balance {balance}');
});

test('formatNumber formats numbers per locale and keeps Latin digits in Arabic', () => {
  assert.equal(formatNumber('en', 12345), '12,345');
  assert.equal(formatNumber('ko', 12345), '12,345');
  assert.equal(formatNumber('ja', 12345), '12,345');
  assert.equal(formatNumber('es', 12345), '12.345');
  assert.equal(formatNumber('ar', 12345), '12,345');
  assert.match(formatNumber('ar', 987654), /^[0-9,.\u066C\u00A0]+$/);
  assert.equal(formatNumber('ar', 0), '0');
});

test('pickDeviceLocale prefers the iOS language list over an Intl value that fell back to en', () => {
  assert.equal(pickDeviceLocale(['ko-KR', 'en-US'], 'en-KR'), 'ko-KR');
  assert.equal(resolveLocale('auto', pickDeviceLocale(['ko-KR'], 'en-KR')), 'ko');
  assert.equal(pickDeviceLocale(['ja-JP'], 'en-JP'), 'ja-JP');
  assert.equal(pickDeviceLocale(null, 'ko-KR'), 'ko-KR');
  assert.equal(pickDeviceLocale([], 'en-US'), 'en-US');
  assert.equal(pickDeviceLocale(['  '], 'en-US'), 'en-US');
  assert.equal(pickDeviceLocale([42], 'ja-JP'), 'ja-JP');
});
