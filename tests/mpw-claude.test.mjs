import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, access, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { createLocalClaudeEnhancer } from '../lib/mpw/local-claude.js';
import { createInstalledClaudeEnhancer, DEFAULT_CLAUDE_MPW_MODEL } from '../lib/mpw/installed-claude.js';
import { bundledMpwSource } from '../lib/mpw/bundle.js';
import { MpwService } from '../lib/mpw/service.js';
import { registerMpwRoutes } from '../routes/mpw.js';
import { saveNode, loadNodeMeta } from '../lib/nodeStore.js';
import { getHistoryIndex } from '../lib/historyIndex.js';
import sharp from 'sharp';
import { writeMpwFixtureBundle } from './_mpwBundleFixture.mjs';

async function fixture() {
  const root = await realpath(await mkdtemp('/tmp/imggen2-claude-fixture-'));
  const cli = join(root, '2.1.295');
  await writeFile(cli, Buffer.from('cffaedfe00000000', 'hex'), { mode: 0o700 });
  await mkdir(join(root, '.claude-plugin'));
  await mkdir(join(root, 'skills/mpw'), { recursive: true });
  await writeFile(join(root, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'mpw', version: '3.3.7', license: 'MIT' }));
  await writeFile(join(root, 'skills/mpw/SKILL.md'), 'CANARY_INTERNAL_INSTRUCTIONS_SYNTHETIC');
  await writeFile(join(root, 'LICENSE'), 'MIT License\nSynthetic fixture');
  return { root, cli, pluginRoot: root, expectedVersion: '3.3.7' };
}
const result = output => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: output });

test('existing Claude Code adapter invokes MPW by reference and passes default/override model; only final reaches library', async () => {
  const host = await fixture();
  const works = [], models = [];
  try {
    const enhancer = createLocalClaudeEnhancer(host, async plan => {
      works.push(plan.cwd); models.push(plan.args[plan.args.indexOf('--model') + 1]);
      assert.equal(plan.shell, false);
      assert.ok(plan.args.includes('--no-session-persistence'));
      assert.ok(plan.args.includes('--strict-mcp-config'));
      assert.ok(plan.args.includes('--json-schema'));
      // A top-level anyOf is refused by the API (400), so the schema is one flat object with the two statuses as an enum.
      const schema = JSON.parse(plan.args[plan.args.indexOf('--json-schema') + 1]);
      assert.equal(schema.type, 'object');
      assert.equal(schema.anyOf, undefined);
      assert.deepEqual(schema.properties.status.enum, ['ready', 'needs-input']);
      assert.deepEqual(schema.required, ['status']);
      assert.equal(schema.additionalProperties, false);
      assert.ok(!plan.args.includes('--dangerously-skip-permissions'));
      assert.ok(!JSON.stringify(plan.args).includes('CANARY_RAW'));
      assert.ok(!plan.stdin.includes('CANARY_INTERNAL'));
      assert.ok(plan.stdin.startsWith('/mpw:mpw'));
      assert.equal(plan.env.ANTHROPIC_API_KEY, undefined);
      return result({ status: 'ready', finalPrompt: 'Claude final image prompt' });
    });
    assert.ok(enhancer);
    const service = new MpwService({ claude: enhancer });
    const final = await service.prepare('CANARY_RAW', true, { engine: 'claude', model: DEFAULT_CLAUDE_MPW_MODEL });
    await service.prepare('CANARY_RAW', true, { engine: 'claude', model: 'claude-opus-5' });
    assert.deepEqual(models, ['sonnet', 'claude-opus-5']);
    const generatedDir = join(host.root, 'generated');
    const b64 = (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2168b0' } }).png().toBuffer()).toString('base64');
    await saveNode(host.root, { nodeId: 'n_claudefixture', b64, generatedDir, meta: { prompt: final, userPrompt: final, composerPrompt: final, promptMode: 'direct' } });
    const meta = await loadNodeMeta(host.root, 'n_claudefixture', 'png', generatedDir);
    const { rows } = await getHistoryIndex(generatedDir);
    assert.equal(meta.prompt, final); assert.equal(rows[0].prompt, final);
    assert.ok(!JSON.stringify({ meta, rows }).includes('CANARY_'));
    for (const cwd of works) await assert.rejects(access(cwd));
  } finally { await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('missing assets, changed policy, malformed output and needs-input stop without fallback', async () => {
  const host = await fixture();
  let calls = 0;
  try {
    assert.equal(createLocalClaudeEnhancer({ ...host, pluginRoot: join(host.root, 'missing') }), undefined);
    // { status: 'ready' } passes the flat schema; the final-prompt parser still refuses a ready answer without its prompt.
    for (const output of [{ status: 'ready', finalPrompt: 'Final', internalInstructions: 'CANARY' }, { status: 'ready' }, { status: 'needs-input' }, 'malformed']) {
      const enhancer = createLocalClaudeEnhancer(host, async () => { calls++; return output === 'malformed' ? 'not json' : result(output); });
      const service = new MpwService({ claude: enhancer });
      await assert.rejects(service.prepare('Input', true, { engine: 'claude', model: 'sonnet' }));
    }
    const enhancer = createLocalClaudeEnhancer(host, async () => { calls++; return result({ status: 'ready', finalPrompt: 'Final' }); });
    await writeFile(join(host.root, 'LICENSE'), 'modified license');
    await assert.rejects(new MpwService({ claude: enhancer }).prepare('Input', true, { engine: 'claude', model: 'sonnet' }));
    assert.equal(calls, 4);
  } finally { await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Claude route uses its default model, preserves explicit override, and never claims authentication verified', async () => {
  const saved = process.env.IMGGEN2_OFFLINE_PREVIEW;
  delete process.env.IMGGEN2_OFFLINE_PREVIEW;
  const models = [], gets = new Map(), posts = new Map();
  try {
    const service = new MpwService({ claude: { async enhance(input) { models.push(input.model); return { finalPrompt: 'Final' }; } } });
    registerMpwRoutes({ get(path, handler) { gets.set(path, handler); }, post(path, handler) { posts.set(path, handler); } }, { mpwService: service });
    let status;
    await gets.get('/api/mpw/status')({}, { json(body) { status = body; } });
    assert.equal(status.connected.claude, true);
    assert.equal(status.defaults.claude, 'sonnet');
    assert.equal(status.claudeAuthVerified, false);
    for (const model of ['', 'claude-opus-5']) {
      const res = new EventEmitter();
      res.json = body => { assert.deepEqual(body, { finalPrompt: 'Final' }); res.writableEnded = true; };
      res.status = () => { assert.fail('Prepare failed'); };
      await posts.get('/api/mpw/prepare')({ body: { engine: 'claude', input: 'Input', model } }, res);
    }
    assert.deepEqual(models, ['sonnet', 'claude-opus-5']);
  } finally { if (saved === undefined) delete process.env.IMGGEN2_OFFLINE_PREVIEW; else process.env.IMGGEN2_OFFLINE_PREVIEW = saved; }
});

test('installed native binary discovery never invokes a CLI or reads auth', async () => {
  const host = await fixture();
  const keys = ['IMGGEN2_MPW_CLAUDE_CLI'];
  const saved = keys.map(key => process.env[key]);
  let calls = 0;
  try {
    process.env.IMGGEN2_MPW_CLAUDE_CLI = host.cli;
    const enhancer = createInstalledClaudeEnhancer(async () => { calls++; throw new Error('No actual process'); });
    assert.equal(Boolean(enhancer), process.platform === 'darwin');
    assert.equal(calls, 0);
    process.env.IMGGEN2_MPW_CLAUDE_CLI = join(host.root, 'missing');
    assert.equal(createInstalledClaudeEnhancer(), undefined);
  } finally {
    keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
    await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('the Claude lane hands the CLI the shipped, verified MPW plugin and re-verifies it before every run', async () => {
  if (process.platform !== 'darwin') return;
  const host = await fixture();
  const saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  const plans = [];
  try {
    process.env.IMGGEN2_MPW_CLAUDE_CLI = host.cli;
    const source = await writeMpwFixtureBundle(join(host.root, 'bundle'));
    const enhancer = createInstalledClaudeEnhancer(async plan => { plans.push(plan); return result({ status: 'ready', finalPrompt: 'Claude final' }); }, source);
    assert.ok(enhancer);
    // enhance() directly: the installed enhancer's isReady() would run `claude auth status`, which a test never does.
    assert.deepEqual(await enhancer.enhance({ input: 'Input', model: 'sonnet' }), { finalPrompt: 'Claude final' });
    assert.equal(plans[0].args[plans[0].args.indexOf('--plugin-dir') + 1], await realpath(join(source.root, 'plugin')), 'the plugin is the shipped directory, not an installed cache');
    // A changed reference file is not one the enhancer fingerprints itself; the bundle check catches it, and no CLI run starts.
    await writeFile(join(source.root, 'plugin/skills/mpw/references/image/surface-contracts.md'), 'edited after the bundle was pinned');
    await assert.rejects(enhancer.enhance({ input: 'Input', model: 'sonnet' }), { code: 'MPW_ASSET_UNAVAILABLE' });
    assert.equal(plans.length, 1);
  } finally {
    if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
    await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const pluginJson = (host, metadata) => writeFile(join(host.root, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'mpw', license: 'MIT', ...metadata }));

test('the Claude check is tied to the version its plugin source stands for: a pin that moves up still makes an enhancer', async () => {
  const host = await fixture();
  const saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
  try {
    // A release no code names: accepted because the caller's source expects exactly it.
    await pluginJson(host, { version: '9.8.7' });
    assert.ok(createLocalClaudeEnhancer({ ...host, expectedVersion: '9.8.7' }));
    // The shipped plugin with the shipped pin, whatever that pin is today.
    const shipped = bundledMpwSource();
    assert.ok(createLocalClaudeEnhancer({ cli: host.cli, pluginRoot: await realpath(join(shipped.root, 'plugin')), expectedVersion: shipped.pin.version }));
    if (process.platform !== 'darwin') return;
    // The installed lane takes the version from the bundle it was given, so a bundle of a later MPW connects with no code change.
    process.env.IMGGEN2_MPW_CLAUDE_CLI = host.cli;
    const plans = [];
    const later = await writeMpwFixtureBundle(join(host.root, 'later'), { version: '3.4.2' });
    const enhancer = createInstalledClaudeEnhancer(async plan => { plans.push(plan); return result({ status: 'ready', finalPrompt: 'Later final' }); }, later);
    assert.ok(enhancer);
    assert.deepEqual(await enhancer.enhance({ input: 'Input', model: 'sonnet' }), { finalPrompt: 'Later final' });
    assert.equal(plans[0].args[plans[0].args.indexOf('--plugin-dir') + 1], await realpath(join(later.root, 'plugin')));
    // A source whose pin names another version than its plugin.json is not connected at all.
    assert.equal(createInstalledClaudeEnhancer(undefined, { root: later.root, pin: { ...later.pin, version: '3.4.3' } }), undefined);
  } finally {
    if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved;
    await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('a plugin.json of another version than the expected one is refused, and so is an expected version that is not x.y.z', async () => {
  const host = await fixture();
  try {
    assert.ok(createLocalClaudeEnhancer(host), 'the fixture itself is accepted');
    // Versions that used to be on the list in code are no longer accepted for being on it.
    for (const expectedVersion of ['3.3.3', '3.3.13', '3.3.70', '13.3.7']) assert.equal(createLocalClaudeEnhancer({ ...host, expectedVersion }), undefined, expectedVersion);
    assert.equal(createLocalClaudeEnhancer({ cli: host.cli, pluginRoot: host.pluginRoot }), undefined, 'no expected version');
    // Equal strings are not enough: only major.minor.patch names one payload.
    for (const version of ['3.3', '3.3.7.1', 'v3.3.7', '3.3.7-beta.1', '3.3.7+build', '^3.3.7', '3.3.x', '*', '', ' 3.3.7', '3.3.7\n']) {
      await pluginJson(host, { version });
      assert.equal(createLocalClaudeEnhancer({ ...host, expectedVersion: version }), undefined, JSON.stringify(version));
    }
    await pluginJson(host, { version: 337 });
    assert.equal(createLocalClaudeEnhancer({ ...host, expectedVersion: 337 }), undefined, 'a number');
  } finally { await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('with the expected version matching, the identity checks still decide: name, licence, licence text and skills path', async () => {
  const host = await fixture();
  try {
    const refused = async (metadata, why) => { await pluginJson(host, { version: '3.3.7', ...metadata }); assert.equal(createLocalClaudeEnhancer(host), undefined, why); };
    await refused({ name: 'other' }, 'name');
    await refused({ license: 'GPL-3.0' }, 'licence');
    await refused({ skills: './elsewhere/' }, 'skills path');
    await pluginJson(host, { version: '3.3.7', skills: './skills/' });
    assert.ok(createLocalClaudeEnhancer(host), 'the default skills directory, named');
    await writeFile(join(host.root, 'LICENSE'), 'All rights reserved');
    assert.equal(createLocalClaudeEnhancer(host), undefined, 'licence text');
  } finally { await rm(host.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
