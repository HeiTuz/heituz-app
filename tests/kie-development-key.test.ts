import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, chmod, symlink, unlink, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadKieDevelopmentKey, saveKieDevelopmentKey, kieDevelopmentKeyPath } from '../lib/kie/developmentKey.js';
import { isolationEnv } from './_isolatedEnv.ts';
const synthetic = 'synthetic-local-test-only';
const options = { enabled: true, offline: false, production: false, host: '127.0.0.1' };
async function isolated(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'imggen2-kie-key-fixture-'));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
test('explicit server-only development load; no discovery in preview/production or remote host', () => isolated(async home => {
  await saveKieDevelopmentKey(synthetic, home);
  assert.equal(await loadKieDevelopmentKey({ ...options, home }), synthetic);
  for (const boundary of [{ enabled: false }, { offline: true }, { production: true }]) {
    assert.equal(await loadKieDevelopmentKey({ ...options, home, ...boundary }), undefined);
  }
  await assert.rejects(loadKieDevelopmentKey({ ...options, home, host: '0.0.0.0' }), /LOOPBACK_REQUIRED/);
}));
test('missing state is false; private save is exclusive; status contains no key', () => isolated(async home => {
  assert.equal(await loadKieDevelopmentKey({ ...options, home }), undefined);
  const status = () => spawnSync(process.execPath, ['scripts/configure-kie-development.mjs', '--status'], {
    cwd: process.cwd(), env: { ...isolationEnv(), HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8',
  });
  assert.equal(status().stdout.trim(), '{"configured":false}');
  await saveKieDevelopmentKey(synthetic, home);
  assert.equal((await stat(kieDevelopmentKeyPath(home))).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(kieDevelopmentKeyPath(home)))).mode & 0o777, 0o700);
  await assert.rejects(saveKieDevelopmentKey('different-synthetic-key', home));
  assert.equal(await loadKieDevelopmentKey({ ...options, home }), synthetic);
  const output = status(); assert.equal(output.status, 0);
  assert.equal(output.stdout.trim(), '{"configured":true}'); assert.equal(output.stderr, '');
  assert.ok(!JSON.stringify(output).includes(synthetic));
}));
test('unsafe permissions, symlinks and malformed secrets reject without diagnostic disclosure', () => isolated(async home => {
  for (const value of ['', 'line\nbreak', 'space value', 'x'.repeat(4097)]) await assert.rejects(saveKieDevelopmentKey(value, home));
  await saveKieDevelopmentKey(synthetic, home);
  const path = kieDevelopmentKeyPath(home);
  await chmod(path, 0o644);
  await assert.rejects(loadKieDevelopmentKey({ ...options, home }), { message: 'KIE_DEVELOPMENT_KEY_UNAVAILABLE' });
  await chmod(path, 0o600); await unlink(path); await symlink('/nonexistent-synthetic-target', path);
  await assert.rejects(loadKieDevelopmentKey({ ...options, home }), { message: 'KIE_DEVELOPMENT_KEY_UNAVAILABLE' });
  const other = join(home, 'other'); await mkdir(other);
  const directory = dirname(kieDevelopmentKeyPath(other)); await mkdir(directory, { recursive: true, mode: 0o755 });
  await chmod(directory, 0o755); await assert.rejects(saveKieDevelopmentKey(synthetic, other), /DIRECTORY_UNSAFE/);
}));
