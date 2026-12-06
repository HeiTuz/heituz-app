import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluateLaunchEnv, parseEnvFile, probeLiveCloud, runLaunchCheck } from '../cloud/ops/launch-check.ts';
import { STORE_CATALOG } from '../shared/cloud/storeCatalog.ts';

function fullProdEnv(): Record<string, string> {
  return {
    IMGGEN2_CLOUD_DB_PATH: '/data/cloud.sqlite',
    IMGGEN2_CLOUD_TRUST_PROXY: '1',
    IMGGEN2_CLOUD_CREDIT_SUPPLIER: 'kie-first',
    IMGGEN2_CLOUD_KIE_KEY: 'secret-kie-value-do-not-print',
    IMGGEN2_CLOUD_REQUIRE_CONSENT: '1',
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
    IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS: 'mobile-id.apps.googleusercontent.com',
    IMGGEN2_CLOUD_APPLE_CLIENT_IDS: 'com.heituz.app',
    IMGGEN2_CLOUD_STORE_IAP_ENABLED: '1',
    IMGGEN2_CLOUD_APPLE_BUNDLE_ID: 'com.heituz.app',
    IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM: '-----BEGIN CERTIFICATE-----\nAPPLE_SECRET_PEM\n-----END CERTIFICATE-----',
    IMGGEN2_CLOUD_PLAY_PACKAGE_NAME: 'com.heituz.app',
    IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'play-sa@heituz.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nPLAY_SECRET_KEY\n-----END PRIVATE KEY-----\n',
    }),
    IMGGEN2_CLOUD_PLAY_RTDN_TOKEN: 'rtdn-secret-token-123456',
    IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION: '1',
    IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER: 'attest-pepper-secret-value-123',
    IMGGEN2_CLOUD_APPLE_TEAM_ID: 'TEAM123456',
    IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM: '-----BEGIN CERTIFICATE-----\nATTEST_CA\n-----END CERTIFICATE-----',
    IMGGEN2_CLOUD_APPLE_ATTEST_ALLOW_SANDBOX: '0',
    IMGGEN2_CLOUD_MODERATION_ENABLED: '1',
    IMGGEN2_CLOUD_ADMIN_TOKEN: 'admin-bearer-secret-987654',
    IMGGEN2_CLOUD_ADMIN_EMAILS: 'ops@heituz.com',
    IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT: '500',
    IMGGEN2_CLOUD_SUPPORT_EMAIL: 'support@heituz.com',
  };
}

test('complete production env passes all checks and never prints secret values', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-launch-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envPath = join(dir, 'cloud.env');
  const env = fullProdEnv();
  const rawEnv = Object.entries(env)
    .map(([k, v]) => `${k}="${v.replace(/\n/g, '\\n')}"`)
    .join('\n');
  writeFileSync(envPath, rawEnv, 'utf8');

  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await runLaunchCheck(['--env-file', envPath, '--format', 'json'], {
    io: { out: l => lines.push(l), err: l => errors.push(l) },
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(errors, []);
  const output = lines.join('\n');
  const parsed = JSON.parse(output) as ReturnType<typeof evaluateLaunchEnv>;
  assert.equal(parsed.ready, true);
  assert.equal(parsed.counts.fail, 0);
  assert.equal(parsed.counts.warn, 0);

  for (const secretMarker of [
    'secret-kie-value-do-not-print',
    'APPLE_SECRET_PEM',
    'PLAY_SECRET_KEY',
    'rtdn-secret-token-123456',
    'attest-pepper-secret-value-123',
    'admin-bearer-secret-987654',
    'support@heituz.com',
  ]) {
    assert.ok(!output.includes(secretMarker), `output leaked ${secretMarker}`);
  }
});

test('minimal beta env fails launch gate and warns on retired fal keys without leaking values', () => {
  const parsedEnv = parseEnvFile(`
# current beta env
IMGGEN2_CLOUD_DB_PATH=/data/cloud.sqlite
IMGGEN2_CLOUD_TRUST_PROXY=1
IMGGEN2_CLOUD_CREDIT_SUPPLIER=fal
IMGGEN2_CLOUD_FAL_ENABLED=1
IMGGEN2_CLOUD_FAL_KEY=secret-fal-do-not-leak
IMGGEN2_CLOUD_KIE_KEY=secret-kie-do-not-leak
IMGGEN2_CLOUD_GOOGLE_CLIENT_ID=not-configured
IMGGEN2_CLOUD_REQUIRE_CONSENT=1
`);
  const report = evaluateLaunchEnv(parsedEnv);
  assert.equal(report.ready, false);
  const byId = new Map(report.checks.map(c => [c.id, c]));
  assert.equal(byId.get('core.supplier')?.status, 'fail');
  assert.equal(byId.get('core.retired_fal')?.status, 'warn');
  assert.equal(byId.get('auth.google_web')?.status, 'fail');
  assert.equal(byId.get('auth.apple')?.status, 'fail');
  assert.equal(byId.get('iap.enabled')?.status, 'fail');
  assert.equal(byId.get('attest.required')?.status, 'fail');
  assert.equal(byId.get('ops.moderation')?.status, 'fail');
  assert.equal(byId.get('ops.support_email')?.status, 'fail');

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('secret-fal-do-not-leak'));
  assert.ok(!serialized.includes('secret-kie-do-not-leak'));
});

test('malformed Play service account JSON and PEM certificates fail safely without leaking raw input', () => {
  const env = fullProdEnv();
  env.IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM = 'NOT_A_CERT_SECRET_123';
  env.IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON = '{bad json secret_456';
  const report = evaluateLaunchEnv(env);
  const byId = new Map(report.checks.map(c => [c.id, c]));
  assert.equal(byId.get('iap.apple')?.status, 'fail');
  assert.equal(byId.get('iap.play')?.status, 'fail');
  assert.equal(byId.get('attest.play')?.status, 'fail');

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('NOT_A_CERT_SECRET_123'));
  assert.ok(!serialized.includes('secret_456'));
});

test('probeLiveCloud validates custom domain, ready, 7-SKU store catalog, and 4 legal pages', async () => {
  const okFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/ready')) return new Response(JSON.stringify({ ready: true }), { status: 200 });
    if (url.endsWith('/v1/store/catalog')) {
      return new Response(JSON.stringify({ products: STORE_CATALOG }), { status: 200 });
    }
    if (url.includes('/legal/')) return new Response('<html>ok</html>', { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const customChecks = await probeLiveCloud('https://api.heituz.com', okFetch);
  assert.ok(customChecks.every(c => c.status === 'pass'), JSON.stringify(customChecks));

  const devFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/ready')) return new Response(JSON.stringify({ ready: true }), { status: 200 });
    if (url.endsWith('/v1/store/catalog')) return new Response('Not Found', { status: 404 });
    if (url.endsWith('/legal/support')) return new Response('Not Found', { status: 404 });
    if (url.includes('/legal/')) return new Response('<html>ok</html>', { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const sslipChecks = await probeLiveCloud('https://heituz-cloud.203.0.113.10.sslip.io', devFetch);
  const byId = new Map(sslipChecks.map(c => [c.id, c]));
  assert.equal(byId.get('live.domain')?.status, 'fail');
  assert.equal(byId.get('live.ready')?.status, 'pass');
  assert.equal(byId.get('live.store_catalog')?.status, 'fail');
  assert.equal(byId.get('live.legal_support')?.status, 'fail');
});
