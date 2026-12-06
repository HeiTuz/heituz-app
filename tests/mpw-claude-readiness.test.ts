import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeAccountReady } from '../lib/mpw/claude-readiness.ts';

test('only an authenticated official Claude account can enable MPW; API keys and logged-out states cannot', async () => {
  const root = await mkdtemp('/tmp/imggen2-claude-status-fixture-');
  try {
    for (const [loggedIn, authMethod, expected] of [[true, 'claude.ai', true], [true, 'api_key', false], [false, 'none', false]] as const) {
      const file = join(root, 'official-status-fixture');
      await writeFile(file, `#!/bin/sh\n[ "$1 $2 $3" = 'auth status --json' ] || exit 1\nprintf '%s' '${JSON.stringify({ loggedIn, authMethod })}'\n`, { mode: 0o700 });
      assert.equal(await claudeAccountReady(file), expected);
    }
    assert.equal(await claudeAccountReady(join(root, 'missing')), false);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
