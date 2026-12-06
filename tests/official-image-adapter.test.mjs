import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { officialImageTransport } from '../lib/mpw/dev/official-image.js';
import { isolationEnv } from './_isolatedEnv.ts';

/** The Python the helper runs with: Homebrew's on a Mac, the system one elsewhere (CI, Linux). */
const PYTHON = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'].find((path) => existsSync(path)) ?? 'python3';

test('official image adapter invokes installed helper once with final text and accepts only a successful receipt', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'official-image-fake-')); let calls = 0;
  try {
    const host = { cli: '/fake/official-codex', skillScripts: '/fake/installed-scripts', wrapper: '/fake/wrapper.py', python: '/fake/python', dataRoot, requestId: 'fixture' };
    const transport = officialImageTransport(host, async plan => {
      calls++; assert.equal(plan.shell, false); assert.equal(plan.env.OPENAI_API_KEY, undefined);
      assert.equal(JSON.parse(plan.stdin).prompt, 'Final only'); assert.equal(plan.timeoutMs, 950000);
      await writeFile(plan.args[3], Buffer.from('synthetic-image'));
      await writeFile(plan.args[4], JSON.stringify({ transport_state: 'succeeded', transport: 'official-codex-cli-subscription', observed_model: null }));
    });
    const result = await transport({ body: JSON.stringify({ prompt: 'Final only', n: 1 }) });
    assert.equal(calls, 1); assert.equal((await result.json()).data[0].b64_json, Buffer.from('synthetic-image').toString('base64'));
    await assert.rejects(transport({ body: JSON.stringify({ prompt: 'Final only', n: 2 }) })); assert.equal(calls, 1);
  } finally { await rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('Python bridge calls the fake installed helper once without redefining the built-in provider', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'official-python-fake-'));
  try {
    await writeFile(join(dataRoot, 'codex_subscription_transport.py'), `import json\nfrom pathlib import Path\nclass TransportError(Exception): pass\ndef build_command(*args, **kwargs): return ["/fake/official", "exec", "--", "image instruction"]\ndef run(prompt, output, images, execute, cli):\n    command = build_command()\n    assert execute is True and images == []\n    assert 'model_provider="openai"' in command\n    assert 'forced_login_method="chatgpt"' in command\n    assert not any(arg.startswith('model_providers.') for arg in command)\n    Path(output).write_bytes(b'synthetic-image')\n    return {"transport_state":"succeeded", "calls":1, "finalPrompt":prompt, "command":command}\n`);
    const receipt = join(dataRoot, 'receipt.json');
    const result = spawnSync(PYTHON, [resolve('scripts/official-codex-image.py'), dataRoot,
      '/fake/official', join(dataRoot, 'output.png'), receipt], { input: JSON.stringify({ prompt: 'Final only' }),
      env: { ...isolationEnv(), PATH: '/usr/bin:/bin', TMPDIR: tmpdir() }, cwd: dataRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const saved = JSON.parse(await readFile(receipt, 'utf8')); assert.equal(saved.calls, 1); assert.equal(saved.finalPrompt, 'Final only');
  } finally { await rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
