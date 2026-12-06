import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startCloud } from '../cloud/main.ts';
import {
  OTA_PUBLIC_KEY_SPKI_B64,
  OTA_RUNTIME_VERSION,
  OTA_SCHEMA,
  otaCanonicalPayload,
  otaManifestSchema,
} from '../shared/cloud/ota.ts';

test('OTA canonical payload signs and verifies with ECDSA P-256 and rejects tampered fields', () => {
  const embeddedKey = createPublicKey({
    key: Buffer.from(OTA_PUBLIC_KEY_SPKI_B64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  assert.equal(embeddedKey.asymmetricKeyType, 'ec');

  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubSpki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const restoredPub = createPublicKey({ key: pubSpki, format: 'der', type: 'spki' });

  const base = {
    schema: OTA_SCHEMA,
    platform: 'ios' as const,
    runtimeVersion: OTA_RUNTIME_VERSION,
    bundleId: '20261201-083000-test',
    sha256: 'a'.repeat(64),
    size: 4096,
    bundlePath: `/v1/ota/ios/bundles/${'a'.repeat(64)}.hbc`,
    publishedAt: '2026-12-01T08:30:00.000Z',
    notes: 'OTA smoke',
  };
  const payload = Buffer.from(otaCanonicalPayload(base), 'utf8');
  const signature = sign('sha256', payload, pair.privateKey).toString('base64');
  const manifest = otaManifestSchema.parse({ ...base, signature });

  assert.equal(verify('sha256', Buffer.from(otaCanonicalPayload(manifest), 'utf8'), restoredPub, Buffer.from(manifest.signature, 'base64')), true);
  assert.equal(
    verify('sha256', Buffer.from(otaCanonicalPayload({ ...manifest, sha256: 'b'.repeat(64) }), 'utf8'), restoredPub, Buffer.from(manifest.signature, 'base64')),
    false,
  );
  assert.equal(
    verify('sha256', Buffer.from(otaCanonicalPayload({ ...manifest, runtimeVersion: '2' }), 'utf8'), restoredPub, Buffer.from(manifest.signature, 'base64')),
    false,
  );
});

test('mountCloudOta serves signed manifest and immutable bundle bytes while rejecting invalid paths', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heituz-ota-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const otaDir = join(dir, 'ota');
  mkdirSync(join(otaDir, 'ios', 'bundles'), { recursive: true });

  const bundleBytes = Buffer.from('fake-hermes-bytecode-payload-0123456789', 'utf8');
  const sha = createHash('sha256').update(bundleBytes).digest('hex');
  writeFileSync(join(otaDir, 'ios', 'bundles', `${sha}.hbc`), bundleBytes);

  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const base = {
    schema: OTA_SCHEMA,
    platform: 'ios' as const,
    runtimeVersion: OTA_RUNTIME_VERSION,
    bundleId: '20261201-083000-test',
    sha256: sha,
    size: bundleBytes.byteLength,
    bundlePath: `/v1/ota/ios/bundles/${sha}.hbc`,
    publishedAt: '2026-12-01T08:30:00.000Z',
  };
  const signature = sign('sha256', Buffer.from(otaCanonicalPayload(base), 'utf8'), pair.privateKey).toString('base64');
  writeFileSync(join(otaDir, 'ios', 'manifest.json'), JSON.stringify({ ...base, signature }));

  const cloud = await startCloud({
    IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'),
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'ota-test-client',
    IMGGEN2_CLOUD_PORT: '0',
    IMGGEN2_CLOUD_OTA_DIR: otaDir,
  });
  t.after(async () => { await cloud.close(); });
  const addr = cloud.server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;

  const iosManifest = await fetch(`${origin}/v1/ota/ios/manifest.json`);
  assert.equal(iosManifest.status, 200);
  assert.equal(iosManifest.headers.get('cache-control'), 'no-store');
  const body = await iosManifest.json();
  assert.equal(body.sha256, sha);

  const androidMissing = await fetch(`${origin}/v1/ota/android/manifest.json`);
  assert.equal(androidMissing.status, 404);

  const bundleRes = await fetch(`${origin}/v1/ota/ios/bundles/${sha}.hbc`);
  assert.equal(bundleRes.status, 200);
  assert.equal(bundleRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(Buffer.from(await bundleRes.arrayBuffer()), bundleBytes);

  assert.equal((await fetch(`${origin}/v1/ota/web/manifest.json`)).status, 400);
  assert.equal((await fetch(`${origin}/v1/ota/ios/bundles/not-a-sha.hbc`)).status, 400);
  assert.equal((await fetch(`${origin}/v1/ota/ios/bundles/${'0'.repeat(64)}.hbc`)).status, 404);
});
