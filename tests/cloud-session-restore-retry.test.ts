import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudSession, type CloudSessionStore } from '../lib/cloud/session.ts';
import { CloudClientError } from '../lib/cloud/client.ts';
import express from 'express';
import { configureCloudRuntime } from '../lib/cloud/runtime.ts';
import { registerCloudSessionRoutes } from '../routes/cloudSession.ts';
import { listenCloud } from './_cloudFixtures.ts';

const stored = JSON.stringify({ token: 't'.repeat(43), accountId: '265072ee-0e9c-47f5-a64f-ecb6322b9b68', expiresAt: 2_000 });

test('a restore that failed at start is tried again and the saved session comes back', async () => {
  // Given: the OS store answers too late once, then answers
  let reads = 0;
  const store: CloudSessionStore = {
    read: async () => { if (reads++ === 0) throw new CloudClientError('CLOUD_DESKTOP_TIMEOUT', 503); return stored; },
    write: async () => {}, delete: async () => { assert.fail('a live session is not deleted'); },
  };
  const session = new CloudSession('https://cloud.example.test', store, async () => {}, () => 1_000);
  await assert.rejects(session.restore(), { code: 'CLOUD_DESKTOP_TIMEOUT' });
  assert.equal(session.restoreError, 'CLOUD_DESKTOP_TIMEOUT');
  assert.equal(session.state().state, 'signedOut');
  // When: two callers ask at once
  await Promise.all([session.retryRestore(), session.retryRestore()]);
  // Then: one more read, and the session is back
  assert.equal(reads, 2);
  assert.equal(session.restoreError, undefined);
  assert.equal(session.state().state, 'ready');
  await session.retryRestore();
  assert.equal(reads, 2, 'a restore that worked is not repeated');
});

test('a logout during a late restore is not undone by it', async () => {
  // Given: a retry whose read is still waiting on the OS store
  let reads = 0, release = (_value: string) => {};
  const store: CloudSessionStore = {
    read: () => reads++ === 0 ? Promise.reject(new CloudClientError('CLOUD_DESKTOP_TIMEOUT', 503)) : new Promise(resolve => { release = resolve; }),
    write: async () => {}, delete: async () => {},
  };
  const session = new CloudSession('https://cloud.example.test', store, async () => {}, () => 1_000);
  await session.restore().catch(() => {});
  const retry = session.retryRestore();
  // When
  await session.logout();
  release(stored);
  await retry;
  // Then
  assert.equal(session.state().state, 'signedOut');
});

test('a logout drops the start-up restore failure, so nothing retries against the store it is clearing', async () => {
  let reads = 0;
  const store: CloudSessionStore = { read: async () => { reads++; throw new CloudClientError('CLOUD_DESKTOP_TIMEOUT', 503); }, write: async () => {}, delete: async () => {} };
  const session = new CloudSession('https://cloud.example.test', store, async () => {}, () => 1_000);
  await session.restore().catch(() => {});
  assert.equal(session.restoreError, 'CLOUD_DESKTOP_TIMEOUT');
  await session.logout();
  await session.retryRestore();
  assert.equal(session.restoreError, undefined);
  assert.equal(reads, 1);
});

test('the credit plan read and the session route both start a retry of a failed restore', async t => {
  let reads = 0;
  const store: CloudSessionStore = {
    read: async () => { if (reads++ === 0) throw new CloudClientError('CLOUD_DESKTOP_TIMEOUT', 503); return stored; },
    write: async () => {}, delete: async () => {},
  };
  const session = new CloudSession('https://cloud.example.test', store, async () => {}, () => 1_000);
  const ctx: { cloudSession?: CloudSession; creditPlanSource?: { read(): Promise<unknown> } } = { cloudSession: session };
  await session.restore().catch(() => {});
  await configureCloudRuntime(ctx as Parameters<typeof configureCloudRuntime>[0], 'https://cloud.example.test');
  assert.equal(session.restoreError, 'CLOUD_DESKTOP_TIMEOUT');
  // credit plan: the answer is the 503 code, and the retry it started brings the session back
  await assert.rejects(ctx.creditPlanSource!.read(), { code: 'CLOUD_DESKTOP_TIMEOUT', status: 503 });
  assert.equal(reads, 2, 'the read itself started the retry');
  await session.retryRestore();
  assert.equal(session.state().state, 'ready');
  // route: a second failed restore is retried by GET /api/cloud/session
  reads = 0;
  const failing = new CloudSession('https://cloud.example.test', store, async () => {}, () => 1_000);
  await failing.restore().catch(() => {});
  const app = express();
  registerCloudSessionRoutes(app, { cloudSession: failing });
  const local = await listenCloud(app);
  t.after(() => local.close());
  assert.deepEqual(await (await fetch(local.base + '/api/cloud/session')).json(), { state: 'signedOut' });
  assert.equal(reads, 2, 'the route itself started the retry');
  await failing.retryRestore();
  assert.equal(failing.state().state, 'ready');
});
