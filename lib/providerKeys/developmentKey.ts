import { constants } from 'node:fs';
import { open, mkdir, lstat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

/**
 * A provider key kept outside the app, for development only: one private file per lane under the user's application-support
 * folder. The app never writes a key into its own settings, never reads one from the environment or a dotenv file, and the
 * product build leaves the loader out. Only the KIE lane uses these functions.
 */
export type DevelopmentLane = 'kie';

const upper = (lane: DevelopmentLane) => lane.toUpperCase();

/** Error codes are written out, per lane: a code assembled from a prefix cannot be found by searching for it. */
const ERRORS: Readonly<Record<DevelopmentLane, Readonly<Record<'invalid' | 'directoryUnsafe' | 'saveFailed' | 'loopbackRequired' | 'keyUnsafe' | 'keyUnavailable', string>>>> = {
  kie: { invalid: 'KIE_DEVELOPMENT_KEY_INVALID', directoryUnsafe: 'KIE_DEVELOPMENT_DIRECTORY_UNSAFE', saveFailed: 'KIE_DEVELOPMENT_SAVE_FAILED',
    loopbackRequired: 'KIE_DEVELOPMENT_LOOPBACK_REQUIRED', keyUnsafe: 'KIE_DEVELOPMENT_KEY_UNSAFE', keyUnavailable: 'KIE_DEVELOPMENT_KEY_UNAVAILABLE' },
};

export function developmentKeyPath(lane: DevelopmentLane, home = homedir()): string {
  return join(home, 'Library', 'Application Support', 'heituz-development', `${lane}.key`);
}

export function validDevelopmentKey(value: string): boolean {
  return value.length > 0 && value.length <= 4096 && !/[\s\x00-\x1f\x7f]/.test(value);
}

export function connectionCheckEnabled(lane: DevelopmentLane, env: NodeJS.ProcessEnv = process.env): boolean {
  return env[`IMGGEN2_${upper(lane)}_DEVELOPMENT`] === '1' && env[`IMGGEN2_${upper(lane)}_CONNECTION_CHECK`] === '1' && env.NODE_ENV !== 'production';
}

export async function saveDevelopmentKey(lane: DevelopmentLane, key: string, home?: string): Promise<void> {
  const errors = ERRORS[lane];
  if (!validDevelopmentKey(key)) throw Error(errors.invalid);
  const path = developmentKeyPath(lane, home), directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0
    || (process.getuid && stat.uid !== process.getuid())) throw Error(errors.directoryUnsafe);
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(key, 'utf8'); await file.sync(); }
  catch { await unlink(path); throw Error(errors.saveFailed); }
  finally { await file.close(); }
}

// Explicit local development only. Never discover keys during offline preview.
export async function loadDevelopmentKey(lane: DevelopmentLane, options: {
  enabled: boolean; offline: boolean; production: boolean; host: string; home?: string;
}): Promise<string | undefined> {
  const errors = ERRORS[lane];
  if (!options.enabled || options.offline || options.production) return undefined;
  if (!['127.0.0.1', 'localhost', '::1'].includes(options.host)) throw Error(errors.loopbackRequired);
  let file;
  try {
    file = await open(developmentKeyPath(lane, options.home), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4097 || (stat.mode & 0o077) !== 0
      || (process.getuid && stat.uid !== process.getuid())) throw Error(errors.keyUnsafe);
    const key = (await file.readFile('utf8')).trim();
    if (!validDevelopmentKey(key)) throw Error(errors.invalid);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    // Avoid paths, filesystem diagnostics and secret values in server logs.
    // eslint-disable-next-line preserve-caught-error -- A filesystem cause can disclose local secret paths.
    throw Error(errors.keyUnavailable);
  } finally { await file?.close(); }
}
