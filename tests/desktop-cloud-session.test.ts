import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { attachCloudBridge, createCloudSecureStore } from '../desktop/lib/cloud-session.mjs';

function fakeSafeStorage() {
  const key = Buffer.alloc(32, 7), iv = Buffer.alloc(12, 4);
  return {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value: string) {
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8');
    },
  };
}

test('desktop secure store writes encrypted bytes only and supports reload, origin isolation and deletion', async t => {
  // Given
  const directory = await mkdtemp(join(tmpdir(), 'imggen2-cloud-store-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const safeStorage = fakeSafeStorage(), origin = 'https://cloud.example.test/';
  const store = createCloudSecureStore({ safeStorage, directory });
  const secret = '{"token":"fixture-device-token","accountId":"account"}';
  // When
  await store.write(origin, secret);
  // Then
  const [file] = await readdir(directory);
  assert.ok(file);
  assert.equal((await readFile(join(directory, file))).includes('fixture-device-token'), false);
  assert.equal(await createCloudSecureStore({ safeStorage, directory }).read(origin), secret);
  assert.equal(await store.read('https://other.example.test/'), null);
  await store.delete(origin);
  assert.equal(await store.read(origin), null);
});

test('desktop secure store refuses unavailable encryption and Linux plaintext fallback without writing', async t => {
  // Given
  const directory = await mkdtemp(join(tmpdir(), 'imggen2-cloud-unavailable-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  for (const safeStorage of [
    { ...fakeSafeStorage(), isEncryptionAvailable: () => false },
    { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'basic_text' },
  ]) {
    const store = createCloudSecureStore({ safeStorage, directory, platform: 'linux' });
    // When / Then
    await assert.rejects(store.write('https://cloud.example.test/', 'secret'), { code: 'CLOUD_SECURE_STORE_UNAVAILABLE' });
    await assert.rejects(store.read('https://cloud.example.test/'), { code: 'CLOUD_SECURE_STORE_UNAVAILABLE' });
  }
  assert.deepEqual(await readdir(directory), []);
});

test('desktop child bridge dispatches secure storage and system browser without renderer IPC', async () => {
  // Given
  const child = Object.assign(new EventEmitter(), { connected: true, send: (value: unknown) => { child.emit('reply', value); } });
  const values = new Map<string, string>(), opened: string[] = [];
  attachCloudBridge(child, { store: {
    read: async (origin: string) => values.get(origin) ?? null,
    write: async (origin: string, value: string) => { values.set(origin, value); },
    delete: async (origin: string) => { values.delete(origin); },
  }, openBrowser: async (url: string) => { opened.push(url); } });
  const request = async (operation: string, value?: string) => {
    const reply = once(child, 'reply', { signal: AbortSignal.timeout(1000) });
    child.emit('message', { channel: 'imggen2.cloud', id: operation, operation, origin: 'https://cloud.example.test', value });
    return (await reply)[0];
  };
  // When
  await request('write', 'secret');
  const read = await request('read');
  await request('open', 'https://accounts.example.test/login');
  await request('delete');
  // Then
  assert.equal(read.value, 'secret');
  assert.equal((await request('read')).value, null);
  assert.deepEqual(opened, ['https://accounts.example.test/login']);
  assert.equal((await request('open', 'file:///private/key')).code, 'CLOUD_DESKTOP_OPERATION_FAILED');
  assert.deepEqual(opened, ['https://accounts.example.test/login']);
  child.emit('exit');
  assert.equal(child.listenerCount('message'), 0);
});

test('server child IPC reaches the desktop secure store and browser opener end to end', async t => {
  // Given
  const directory = await mkdtemp(join(tmpdir(), 'imggen2-cloud-ipc-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const store = createCloudSecureStore({ safeStorage: fakeSafeStorage(), directory });
  const opened: string[] = [];
  const child = fork(new URL('./_cloudBridgeProcess.ts', import.meta.url), [], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += String(chunk); });
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
  // When
  attachCloudBridge(child, { store, openBrowser: async (url: string) => { opened.push(url); } });
  const [code] = await exited;
  // Then
  assert.equal(code, 0, stderr);
  assert.deepEqual(opened, ['https://accounts.example.test/login']);
  assert.deepEqual(await readdir(directory), []);
});
