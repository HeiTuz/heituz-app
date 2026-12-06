// Explicit developer invocation after approval; imports/config/auth/model work are lazy.
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args[0] !== '--execute-approved') throw new Error('Requires explicit approved execution; no action performed');
const [requestId, mpwModel, imageModel, cli, pluginRoot, input] = args.slice(1);
if (args.length !== 7 || !requestId || !mpwModel || !imageModel || !cli || !pluginRoot || !input) {
  throw new Error('Arguments: --execute-approved REQUEST_ID MPW_MODEL IMAGE_MODEL CLI PLUGIN_ROOT INPUT');
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = join(root, '.one-shot-data');
// No dotenv or ordinary server boot. Drop ambient provider credentials and overrides.
const keep = new Set(['HOME', 'PATH', 'TMPDIR', 'LANG', 'TZ']);
for (const key of Object.keys(process.env)) if (!keep.has(key)) delete process.env[key];
process.env.IMGGEN2_OFFLINE_PREVIEW = '1';
process.env.IMGGEN2_CONFIG_DIR = join(root, '.offline-preview-data');
const { config } = await import('../config.js');
config.storage.dbPath = join(dataRoot, 'state.sqlite');
const { assertNativeCliReady } = await import('../lib/mpw/dev/native-preflight.js');
await assertNativeCliReady(resolve(cli));
const { createDeveloperMpwService } = await import('../lib/mpw/dev/bridge.js');
const { runOneShotCodex } = await import('../lib/mpw/dev/one-shot.js');
const { officialImageTransport } = await import('../lib/mpw/dev/official-image.js');
const mpwService = createDeveloperMpwService({ codex: { cli: resolve(cli), pluginRoot: resolve(pluginRoot) } });
if (!mpwService.connected().codex) throw new Error('Explicit installed MPW bridge unavailable; no fallback');
const imageTransport = officialImageTransport({ cli: resolve(cli), skillScripts: join(process.env.HOME ?? '', '.codex/skills/HeiTuz/scripts'),
  wrapper: join(root, 'scripts/official-codex-image.py'), python: '/opt/homebrew/bin/python3', dataRoot, requestId });
console.log(JSON.stringify(await runOneShotCodex({ dataRoot, requestId, mpwModel, imageModel, input, mpwService, imageTransport })));
