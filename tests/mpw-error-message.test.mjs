import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, stop } from 'esbuild';

// The module reads its words through the application's translator; here the translator reads the dictionary file directly.
const compiled = await build({ entryPoints: ['ui/src/lib/mpwErrorMessage.ts'], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{ name: 'dictionary-translator', setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)i18n$/ }, () => ({ path: 'translator', namespace: 'dictionary' }));
    builder.onLoad({ filter: /.*/, namespace: 'dictionary' }, () => ({ contents: 'export const t = (key) => globalThis.__translate(key);', loader: 'js' }));
  } }] });
const { mpwErrorMessage } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
stop();
const LOCALES = ['ko', 'en', 'zh-Hans', 'zh-Hant'];
const dictionaries = Object.fromEntries(LOCALES.map((locale) => [locale, JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, 'utf8'))]));
const CODES = ['MPW_INPUT_TOO_LONG', 'MPW_INVALID_INPUT', 'MPW_SOURCE_REQUIRED', 'MPW_INVALID_REFERENCE', 'MPW_REFERENCE_UNSUPPORTED', 'MPW_ASSET_UNAVAILABLE',
  'MPW_NEEDS_INPUT', 'MPW_DISCONNECTED', 'MPW_MODEL_REQUIRED', 'MPW_INVALID_FINAL', 'MPW_UNUSABLE', 'WORKFLOW_PROMPT_CYCLE', 'WORKFLOW_PROMPT_UNSUPPORTED', 'WORKFLOW_MPW_NEEDS_INPUT'];

test('every error code has its own sentence in every language, and an unknown error gets the general one', () => {
  for (const locale of LOCALES) {
    globalThis.__translate = (key) => key.split('.').reduce((node, part) => node?.[part], dictionaries[locale]) ?? key;
    const general = mpwErrorMessage(new Error('anything'));
    assert.equal(general, dictionaries[locale].mpw.errors.generic, locale);
    for (const code of CODES) {
      const message = mpwErrorMessage({ code });
      assert.ok(!message.startsWith('mpw.errors.'), `${locale} ${code}: the key resolves`);
      if (code !== 'MPW_REFERENCE_UNSUPPORTED') assert.notEqual(message, general, `${locale} ${code}: not the general sentence`);
    }
    assert.equal(mpwErrorMessage({ code: 'MPW_REFERENCE_UNSUPPORTED' }), mpwErrorMessage({ code: 'MPW_INVALID_REFERENCE' }), locale);
  }
});
