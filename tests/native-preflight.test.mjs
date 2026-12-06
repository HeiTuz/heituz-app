import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNativeCliReady } from '../lib/mpw/dev/native-preflight.js';

test('native preflight uses only supported flags, makes no model call and exposes no raw output on failure', async () => {
  let calls = 0;
  await assert.rejects(assertNativeCliReady('/fake/official', async (_cli, args) => {
    calls++; assert.deepEqual(args.slice(-2), ['login', 'status']); assert.ok(!args.includes('exec'));
    assert.ok(!args.some(arg => arg.startsWith('model_providers.')));
    return { code: 1, stdout: 'SYNTHETIC_DO_NOT_ECHO', stderr: 'Synthetic unavailable' };
  }), error => error.code === 'OFFICIAL_CLI_NOT_READY' && !error.message.includes('SYNTHETIC_DO_NOT_ECHO'));
  assert.equal(calls, 1);
});

test('native preflight requires ChatGPT and explicitly reports that SDK retries are not disabled', async () => {
  const ready = await assertNativeCliReady('/fake/official', async (_cli, args) => {
    assert.ok(args.includes('model_provider="openai"')); assert.ok(args.includes('forced_login_method="chatgpt"'));
    return { code: 0, stdout: 'Logged in using ChatGPT', stderr: '' };
  });
  assert.equal(ready.compatible, true); assert.equal(ready.sdkRetriesDisabled, false); assert.equal(ready.appAutomaticResubmission, false);
  await assert.rejects(assertNativeCliReady('/fake/official', async () => ({ code: 0, stdout: 'API key login', stderr: '' })), { code: 'OFFICIAL_CLI_NOT_READY' });
});
