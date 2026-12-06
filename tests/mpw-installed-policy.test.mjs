import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from '../lib/mpw/installed-policy.js';
import { createImggen2MpwService } from '../lib/mpw/imggen2-enhancer.js';
import { buildImggen2MetadataPayload, buildImggen2Xmp } from '../lib/imageMetadata.js';
import { buildTransportPayload } from '../lib/promptBuilder/transport.js';
import { saveNode, loadNodeMeta } from '../lib/nodeStore.js';
import { getHistoryIndex } from '../lib/historyIndex.js';
import sharp from 'sharp';
import { writeMpwFixtureBundle } from './_mpwBundleFixture.mjs';

test('installed MPW contract reaches system transport only, final prompt alone reaches metadata', async () => {
  const root = await mkdtemp('/tmp/imggen2-mpw-policy-');
  try {
    const source = await writeMpwFixtureBundle(root);
    const policy = await loadInstalledMpwPolicy(source);
    assert.ok(policy.includes('CANARY_MPWPOLICY'));
    assert.ok(policy.includes('CANARY_S2'));
    assert.ok(policy.includes('CANARY_PARAMETER'));
    assert.ok(!policy.includes('EXCLUDED_WEB_RULE'));
    assert.ok(!policy.includes('EXCLUDED_SPECIALIZED_RULE'));
    const ctx = { oauthReadyState: 'ready' };
    let calls = 0;
    const service = createImggen2MpwService(ctx, async (_ctx, input, _lanes, _signal, serverPolicy) => {
      calls++;
      const transport = buildTransportPayload('oauth', input.model, input.messages, undefined, serverPolicy.systemPrompt);
      assert.ok(transport.body.messages[0].content.includes('CANARY_MPWPOLICY'));
      assert.equal(transport.body.messages[1].content, 'CANARY_RAW_INPUT');
      assert.ok(!JSON.stringify(input).includes('CANARY_MPWPOLICY'));
      return { message: { content: '{"status":"ready","finalPrompt":"Final image prompt"}' } };
    }, () => loadInstalledMpwPolicy(source));
    const final = await service.prepare('CANARY_RAW_INPUT', true, { engine: 'codex', model: 'gpt-6-sol' });
    const metadata = buildImggen2Xmp(buildImggen2MetadataPayload({ prompt: final, userPrompt: final, promptMode: 'direct' }));
    assert.ok(metadata.includes('Final image prompt'));
    assert.ok(!metadata.includes('CANARY_'));
    assert.equal(calls, 1);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('missing or unlicensed assets stop before a text request, with no generic fallback', async () => {
  const root = await mkdtemp('/tmp/imggen2-mpw-license-');
  let calls = 0;
  try {
    for (const stage of ['missing', 'unlicensed']) {
      const source = stage === 'unlicensed' ? await writeMpwFixtureBundle(root, { license: 'unknown' }) : { root, pin: { version: '3.3.13', manifestSha256: '0'.repeat(64) } };
      const service = createImggen2MpwService({ oauthReadyState: 'ready' }, async () => { calls++; throw new Error('Must not submit'); }, () => loadInstalledMpwPolicy(source));
      await assert.rejects(service.prepare('Input', true, { engine: 'codex', model: 'gpt-6-sol' }), { code: 'MPW_ASSET_UNAVAILABLE' });
    }
    assert.equal(calls, 0);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('MPW unresolved conditions stop downstream generation and do not expose review data', async () => {
  let generated = 0;
  const service = createImggen2MpwService({ oauthReadyState: 'ready' }, async () => ({ message: { content: '{"status":"needs-input"}' } }), async () => 'SYNTHETIC POLICY');
  await assert.rejects(async () => {
    const prompt = await service.prepare('Input', true, { engine: 'codex', model: 'gpt-6-sol' });
    generated += Boolean(prompt);
  }, { code: 'MPW_NEEDS_INPUT' });
  assert.equal(generated, 0);
});

test('original text client applies server policy and original library retains final-only prompt', async () => {
  const root = await mkdtemp('/tmp/imggen2-mpw-library-');
  const savedFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.ok(String(url).startsWith('http://127.0.0.1:'));
    const payload = JSON.parse(init.body);
    assert.equal(payload.messages[0].content, 'CANARY_PRIVATE_SERVER_POLICY');
    assert.equal(payload.messages[1].content, 'CANARY_RAW_INPUT');
    assert.equal(payload.model, 'gpt-6-sol');
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"status":"ready","finalPrompt":"Final library image prompt"}' } }] }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const ctx = { oauthTransport: 'proxy', oauthReadyState: 'ready' };
    const service = createImggen2MpwService(ctx, undefined, async () => 'CANARY_PRIVATE_SERVER_POLICY');
    const final = await service.prepare('CANARY_RAW_INPUT', true, { engine: 'codex', model: 'gpt-6-sol' });
    const b64 = (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2168b0' } }).png().toBuffer()).toString('base64');
    await saveNode(root, { nodeId: 'n_mpwfixture', b64, generatedDir: root, meta: { prompt: final, userPrompt: final, composerPrompt: final, promptMode: 'direct', nodeId: 'n_mpwfixture' } });
    const meta = await loadNodeMeta(root, 'n_mpwfixture', 'png', root);
    const { rows } = await getHistoryIndex(root);
    assert.equal(meta.prompt, 'Final library image prompt');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].prompt, final);
    assert.equal(rows[0].userPrompt, final);
    assert.ok(!JSON.stringify({ meta, rows }).includes('CANARY_'));
    assert.equal(calls, 1);
  } finally { globalThis.fetch = savedFetch; await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});


test('the shipped version uses writing assets without native JSON envelope; a bundle that is not the pinned version fails closed', async () => {
  const root = await mkdtemp('/tmp/imggen2-mpw-current-');
  try {
    const source = await writeMpwFixtureBundle(join(root, 'ok'));
    const writing = await loadInstalledMpwWritingPolicy(source);
    assert.match(writing, /CANARY_MPWPOLICY/);
    assert.doesNotMatch(writing, /Output exactly one JSON/);
    // The manifest says another version than the code pins.
    const other = await writeMpwFixtureBundle(join(root, 'other'), { manifestVersion: '999.0.0' });
    await assert.rejects(loadInstalledMpwWritingPolicy(other), { code: 'MPW_ASSET_UNAVAILABLE' });
    // The plugin manifests and SKILL.md say another version than the pin.
    const skewed = await writeMpwFixtureBundle(join(root, 'skewed'), { files: { 'skills/mpw/SKILL.md': '---\nversion: "3.3.7"\n---\n## 작성과 검수\n' } });
    await assert.rejects(loadInstalledMpwWritingPolicy(skewed), { code: 'MPW_ASSET_UNAVAILABLE' });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
