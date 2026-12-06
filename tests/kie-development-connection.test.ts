import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Express } from 'express';
import { executionTestProcess } from './_executionTestProcess.ts';
import { saveKieDevelopmentKey, kieConnectionCheckEnabled } from '../lib/kie/developmentKey.js';
import { configureKieConnectionCheck } from '../routes/kieDevelopment.ts';
if (executionTestProcess(import.meta.url)) {
  const home = await mkdtemp(join(tmpdir(), 'imggen2-kie-connection-fixture-'));
  Object.assign(process.env, { HOME: home, IMGGEN2_CONFIG_DIR: home, IMGGEN2_DB_PATH: join(home, 'test.db'),
    DOTENV_CONFIG_PATH: join(home, 'empty.env'), IMGGEN2_KIE_DEVELOPMENT: '1', IMGGEN2_KIE_CONNECTION_CHECK: '1',
    IMGGEN2_NO_OAUTH_PROXY: '1', NODE_ENV: 'development', IMGGEN2_LOG_LEVEL: 'silent' });
  await writeFile(join(home, 'empty.env'), ''); await writeFile(join(home, 'config.json'), '{}');
  await saveKieDevelopmentKey('synthetic-connection-only', home);
  test.after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  test('normal runtime loader recognizes local development key without enabling other credentials or network', async () => {
    const prior = globalThis.fetch; let requests = 0;
    globalThis.fetch = async () => { requests++; throw Error('NETWORK_FORBIDDEN'); };
    try {
      const { createRuntimeContext } = await import('../server.ts');
      const ctx = await createRuntimeContext();
      assert.equal(!!ctx.kieApiKey, true);
      assert.equal(ctx.openai, null); assert.equal(ctx.oauthReadyState, 'disabled');
      for (const field of ['hasApiKey', 'hasXaiApiKey', 'hasGeminiApiKey', 'hasAtlasCloudApiKey', 'hasMinimaxApiKey', 'hasNaiApiKey', 'hasVertexKey']) assert.equal(ctx[field], false);
      const routes = new Map<string, Function>();
      configureKieConnectionCheck({ get: (path, handler) => routes.set(path, handler) } as unknown as Express, ctx);
      let response;
      routes.get('/api/kie/development/status')!({}, { json: value => { response = value; } });
      assert.deepEqual(response, { configured: true });
      assert.deepEqual([...routes.keys()], ['/api/health', '/api/kie/development/status']);
      ctx.kieApiKey = '';
      routes.get('/api/kie/development/status')!({}, { json: value => { response = value; } });
      assert.deepEqual(response, { configured: false }); assert.equal(requests, 0);
    } finally { globalThis.fetch = prior; }
  });
  test('connection check requires both explicit development flags and excludes production', () => {
    assert.equal(kieConnectionCheckEnabled({ IMGGEN2_KIE_DEVELOPMENT: '1', IMGGEN2_KIE_CONNECTION_CHECK: '1' }), true);
    for (const env of [{}, { IMGGEN2_KIE_CONNECTION_CHECK: '1' }, { IMGGEN2_KIE_DEVELOPMENT: '1' },
      { IMGGEN2_KIE_DEVELOPMENT: '1', IMGGEN2_KIE_CONNECTION_CHECK: '1', NODE_ENV: 'production' }]) assert.equal(kieConnectionCheckEnabled(env), false);
  });
}
