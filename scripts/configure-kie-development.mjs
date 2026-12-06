// Operator terminal only: no browser, clipboard, environment key or provider request.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { saveKieDevelopmentKey, loadKieDevelopmentKey } from '../lib/kie/developmentKey.js';

function hiddenInput() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('INTERACTIVE_TERMINAL_REQUIRED');
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  process.stdout.write('KIE development key (hidden; no network validation): ');
  return new Promise((resolve, reject) => {
    let answered = false;
    input.once('line', value => { answered = true; input.close(); process.stdout.write('\n'); resolve(value.trim()); });
    input.once('SIGINT', () => input.close());
    input.once('close', () => { if (!answered) reject(Error('INPUT_CANCELED')); });
  });
}
async function configure() {
  const key = await hiddenInput();
  await saveKieDevelopmentKey(key); // Never overwrite an existing key.
  console.log('KIE development key: configured (********). No provider call was made.');
}
try {
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--status')) throw Error('NO_KEY_ARGUMENTS');
  if (process.argv[2] === '--status') {
    const key = await loadKieDevelopmentKey({ enabled: true, offline: false, production: false, host: '127.0.0.1' });
    console.log(JSON.stringify({ configured: key !== undefined }));
  } else await configure();
} catch {
  console.error('KIE development setup failed or canceled. Check private directory/file permissions; an existing key is never overwritten.');
  process.exitCode = 1;
}
