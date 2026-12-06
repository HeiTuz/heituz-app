import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '..');

test('metro resolveRequest prefers .ts/.tsx sources over stale sibling .js outputs', () => {
  const metroConfig = require('../mobile/engine-harness/metro.config.js');
  const seen: string[] = [];
  const mockContext = {
    originModulePath: path.join(repoRoot, 'shared/preset/feedSchema.ts'),
    resolveRequest(_ctx: unknown, moduleName: string) {
      seen.push(moduleName);
      return { type: 'sourceFile', filePath: moduleName };
    },
  };

  metroConfig.resolver.resolveRequest(mockContext, './feedTypes.js', 'android');
  metroConfig.resolver.resolveRequest(mockContext, './missing-ts-sibling.js', 'android');
  metroConfig.resolver.resolveRequest(
    { ...mockContext, originModulePath: path.join(repoRoot, 'node_modules/zod/index.js') },
    './feedTypes.js',
    'android',
  );

  assert.deepEqual(seen, ['./feedTypes.ts', './missing-ts-sibling.js', './feedTypes.js']);
});
