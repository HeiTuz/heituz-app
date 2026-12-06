import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, stop } from 'esbuild';
const compiled = await build({ entryPoints: ['ui/src/lib/generationSummary.ts'], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
const { generationSummary } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const costLineCompiled = await build({ entryPoints: ['ui/src/lib/costLine.ts'], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
const { costLineOf, costLineText, subscriptionCountText } = await import(`data:text/javascript;base64,${Buffer.from(costLineCompiled.outputFiles[0].text).toString('base64')}`);
stop();
const dictionaries = Object.fromEntries(['ko', 'en', 'zh-Hans', 'zh-Hant'].map((locale) => [locale, JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, 'utf8'))]));
const translator = (locale) => (key, vars = {}) => {
  const text = key.split('.').reduce((node, part) => node?.[part], dictionaries[locale]);
  assert.equal(typeof text, 'string', `${locale} has ${key}`);
  return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
};
const base = { provider: 'api', uiMode: 'classic', imageModel: 'gpt-5.6-luna', imageToolModel: null, quality: 'medium', count: 2, multimode: false, multimodeMaxImages: 4, referenceImages: ['fake-a'], providerUrlReference: null, referenceLimit: 10, videoModelSelected: false, videoResolution: '720p', videoAspectRatio: '16:9', comfyWorkflow: null, comfyVideoWorkflow: null };
test('core summary follows payload model, attached references, count and size', () => {
  const view = generationSummary(base, '1024x1024');
  assert.equal(view.model, base.imageModel);
  assert.equal(view.refs, 1);
  assert.equal(view.count, 2);
  assert.equal(view.size, '1:1 · 1024×1024');
  const changed = generationSummary({ ...base, imageModel: 'gpt-5.6-sol', referenceImages: ['a', 'b', 'c'], count: 4 }, '1536x1024');
  assert.equal(changed.model, 'gpt-5.6-sol'); assert.equal(changed.refs, 3); assert.equal(changed.size, '3:2 · 1536×1024');
});
test('multimode maximum and NAI forced single/no-reference support match dispatch', () => {
  const multi = generationSummary({ ...base, multimode: true }, '1024x1024');
  assert.equal(multi.count, 4); assert.equal(multi.maximum, true);
  const nai = generationSummary({ ...base, provider: 'nai', imageModel: 'nai-diffusion-5-full', multimode: true }, '1024x1024');
  assert.equal(nai.count, 1); assert.equal(nai.maximum, false); assert.equal(nai.refsUnsupported, true);
});
test('URL override excludes unsubmitted attached images and provider caps remain visible', () => {
  assert.equal(generationSummary({ ...base, providerUrlReference: 'synthetic-url' }, 'auto').refs, 0);
  assert.equal(generationSummary({ ...base, providerUrlReference: 'synthetic-url' }, 'auto').urlReference, true);
  assert.equal(generationSummary({ ...base, provider: 'minimax', referenceImages: ['a', 'b'] }, 'auto').refsUnsupported, true);
});
test('video summary uses existing video payload state instead of image size/count', () => {
  const view = generationSummary({ ...base, provider: 'grok', videoModelSelected: 'grok-imagine-video-1.5', count: 4, multimode: true }, '1024x1024');
  assert.equal(view.model, 'grok-imagine-video-1.5'); assert.equal(view.count, 1); assert.equal(view.size, '16:9 · 720p');
  assert.equal(generationSummary({ ...base, provider: 'grok', videoModelSelected: 'grok-imagine-video-1.5', providerUrlReference: 'synthetic-url' }, 'auto').refs, 1);
});
test('dynamic comfy capabilities remain explicitly unconfirmed', () => {
  const comfy = generationSummary({ ...base, provider: 'comfy', comfyWorkflow: 'fake-workflow' }, '1024x1024');
  assert.equal(comfy.model, 'fake-workflow'); assert.equal(comfy.maximum, false); assert.equal(comfy.dynamic, true);
});

test("fixed adapter does not advertise a stale requested resolution", () => {
  const view = generationSummary({ ...base, provider: "agy", imageModel: "gemini-3-pro-image" }, "4096x4096");
  assert.equal(view.size, null);
});

test('cost line says who pays in exactly three states (a credit model that cannot be asked, an account, unknown) and never calls anything free', () => {
  const sub = costLineOf({ billing: 'subscription', count: 2, maximum: false, mpw: false });
  const subMpw = costLineOf({ billing: 'subscription', count: 2, maximum: false, mpw: true });
  const credits = costLineOf({ billing: 'credits', count: 1, maximum: false, mpw: false });
  const unknown = costLineOf({ billing: undefined, count: 1, maximum: false, mpw: false });
  assert.deepEqual(sub, { kind: 'subscription', images: 2, text: 0, maximum: false });
  assert.deepEqual(subMpw, { kind: 'subscription', images: 2, text: 1, maximum: false });
  assert.deepEqual(credits, { kind: 'creditsNotReady', reason: 'pending' });
  assert.deepEqual(unknown, { kind: 'unknown' });
  const ko = translator('ko'), en = translator('en');
  // The line says the account's limit is used and no credits are; the count of images and text calls is the tooltip's.
  assert.equal(costLineText(ko, sub), '내 계정 사용 한도로 만들어요 · 크레딧은 쓰지 않아요');
  assert.equal(costLineText(ko, subMpw), costLineText(ko, sub));
  assert.equal(subscriptionCountText(ko, sub), '내 계정 · 2장');
  assert.equal(subscriptionCountText(ko, subMpw), '내 계정 · 2장 · 텍스트 1회');
  assert.equal(costLineText(ko, credits), '크레딧 견적 준비 전 · 지금은 실행할 수 없습니다');
  assert.equal(costLineText(ko, unknown), '비용 미확인 · 비용이 들 수 있습니다');
  assert.equal(subscriptionCountText(en, sub), 'My account · 2 images');
  assert.equal(subscriptionCountText(en, subMpw), 'My account · 2 images · 1 text calls');
  assert.equal(costLineText(en, credits), 'Credit quotes are not ready · cannot run yet');
  assert.equal(costLineText(en, unknown), 'Cost unknown · may incur charges');
  for (const locale of Object.keys(dictionaries)) {
    const t = translator(locale);
    for (const view of [sub, subMpw, credits, unknown, costLineOf({ billing: 'subscription', count: 4, maximum: true, mpw: false }), costLineOf({ billing: 'subscription', count: 4, maximum: true, mpw: true })]) {
      const text = costLineText(t, view);
      assert.doesNotMatch(text, /\{\w+\}|cost\.line/, `${locale}: every variable filled and every key present`);
      if (view.kind === 'subscription') assert.doesNotMatch(subscriptionCountText(t, view), /\{\w+\}|cost\.line/, `${locale}: the count text too`);
      // No state uses the word, not even to deny it: an unknown cost says it may incur charges.
      assert.doesNotMatch(text, /무료|free|免费|免費/i, `${locale}: no state claims free`);
    }
  }
});

test('cost line: a subscription count the form does not know, or no capability, is unknown rather than zero', () => {
  assert.deepEqual(costLineOf({ billing: 'subscription', count: null, maximum: false, mpw: false }), { kind: 'unknown' });
  assert.deepEqual(costLineOf({ billing: 'dev', count: 1, maximum: false, mpw: false }), { kind: 'unknown' });
  const en = translator('en');
  assert.equal(subscriptionCountText(en, costLineOf({ billing: 'subscription', count: 4, maximum: true, mpw: false })), 'My account · up to 4 images');
  assert.equal(subscriptionCountText(translator('ko'), costLineOf({ billing: 'subscription', count: 4, maximum: true, mpw: true })), '내 계정 · 최대 4장 · 텍스트 1회');
});

test("U6e: the summary names the model the way the model select does, and keeps the request id for the tooltip", () => {
  const gpt = generationSummary({ ...base, provider: 'oauth', imageModel: 'gpt-6.1-sol' }, '1024x1024');
  assert.equal(gpt.model, 'gpt-6.1-sol', 'the request id is unchanged');
  assert.equal(gpt.modelLabel, 'GPT-6.1 Sol', 'the select row shortLabel');
  const unknown = generationSummary({ ...base, provider: 'oauth', imageModel: 'gpt-not-listed' }, '1024x1024');
  assert.equal(unknown.modelLabel, 'gpt-not-listed', 'a model with no select row keeps its id');
  const video = generationSummary({ ...base, provider: 'grok', videoModelSelected: 'grok-imagine-video-1.5' }, '1024x1024');
  assert.equal(video.modelLabel, 'grok-imagine-video-1.5');
  const comfy = generationSummary({ ...base, provider: 'comfy', comfyWorkflow: 'fake-workflow' }, '1024x1024');
  assert.equal(comfy.modelLabel, 'fake-workflow');
});

test("U6e: the summary line shows the select's model name, and the request id only as its tooltip", () => {
  const source = readFileSync('ui/src/components/GenerationSummary.tsx', 'utf8');
  assert.match(source, /title=\{view\.model \|\| undefined\}>\s*\{t\("generationSummary\.model"\)\}: \{view\.modelLabel \|\| t\("generationSummary\.unselected"\)\}/);
});

test("B3a: each summary item that has a control is a button that moves focus to it; nothing is changed by pressing it", () => {
  const source = readFileSync('ui/src/components/GenerationSummary.tsx', 'utf8');
  // The model, the references, the size and the count are the items; the size and the count are buttons only where the selected model has the control.
  for (const attribute of ['target="model"', 'target="refs"', 'target={slots.size ? "size" : null}', 'target={slots.count === "free" ? "count" : null}']) assert.ok(source.includes(attribute), attribute);
  assert.match(source, /<button type="button" className=\{`generation-summary__item/);
  assert.match(source, /onClick=\{\(\) => jump\(target\)\}/);
  // Moving focus only: the jump module reads the page and calls focus(); it imports no store.
  const jump = readFileSync('ui/src/components/form/optionFocus.ts', 'utf8');
  assert.doesNotMatch(jump, /useAppStore|setState/);
  assert.match(jump, /element\.focus\(\)/);
});
