import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buildMpwFixtureBundle } from './_mpwBundleFixture.mjs';

/**
 * A signed MPW update channel for tests: fixed keys, a pointer, its channel file, the payload it names, and a release
 * placed in a config folder as a finished download would be.
 *
 *   const release = buildMpwFixtureRelease({ version: '3.4.3' });          // { pin, pointer, channelText, payloadText, ... }
 *   verifyMpwChannel(release.channelText, [KEY_A.trusted]);
 *   const { root, pin } = await installMpwFixtureRelease(configDir, { version: '3.4.3' });
 *
 * The private keys are the published RFC 8032 section 7.1 test vectors (TEST 1 to 3). They protect nothing and exist only
 * here; the app's own key list (`MPW_CHANNEL_KEYS`) never holds them.
 */
const TEST_KEYS = {
  'test-a': '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g\n-----END PRIVATE KEY-----\n',
  'test-b': '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIEzNCJso/5banbbDRuwRTg9bijGfNaumJNqM9u1PuKb7\n-----END PRIVATE KEY-----\n',
  'test-c': '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIMWqjfQ/n4N77bdELzHct7Fm04U1B28JS4XOOi4LRFj3\n-----END PRIVATE KEY-----\n',
};

function testKey(kid) {
  const privateKey = createPrivateKey(TEST_KEYS[kid]);
  // The raw key is the last 32 bytes of the SPKI encoding.
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  return { kid, privateKey, trusted: { kid, publicKey } };
}

/** `trusted` is the entry for the app's key list; `privateKey` signs. */
export const KEY_A = testKey('test-a');
export const KEY_B = testKey('test-b');
/** A key no test puts in the trusted list: what an attacker has. */
export const KEY_C = testKey('test-c');

const sha256 = data => createHash('sha256').update(data).digest('hex');

/** A pointer object with every field the schema has. `overrides` replaces or adds fields; a value of `undefined` removes one. */
export function mpwPointer(overrides = {}) {
  const version = 'version' in overrides ? overrides.version : '3.4.3';
  const pointer = { schema: 'imggen2.mpw-channel/1', version, manifestSha256: 'a'.repeat(64), payloadSha256: 'b'.repeat(64),
    distTag: `mpw-plugin-v${version}`, sourceCommit: 'c'.repeat(40), loader: 1, ...overrides };
  for (const [name, value] of Object.entries(pointer)) if (value === undefined) delete pointer[name];
  return pointer;
}

/** The channel file for a pointer (an object, or the exact text to sign), signed by `key`. `kid` names another key than the signer's. */
export function signMpwChannel(pointer, key = KEY_A, { kid = key.kid } = {}) {
  const text = typeof pointer === 'string' ? pointer : JSON.stringify(pointer);
  return JSON.stringify({ pointer: text, kid, sig: sign(null, Buffer.from(text, 'utf8'), key.privateKey).toString('base64') });
}

/**
 * One release, in memory: the bundle (options as for buildMpwFixtureBundle, with the reference file by default), the payload
 * file a server would host, and the signed channel file that names both.
 * @param {Parameters<typeof buildMpwFixtureBundle>[0] & { key?: typeof KEY_A, pointer?: Record<string, unknown> }} [options]
 */
export function buildMpwFixtureRelease({ key = KEY_A, pointer: pointerOverrides = {}, ...bundleOptions } = {}) {
  const { manifest, files, pin } = buildMpwFixtureBundle({ version: '3.4.3', reference: true, ...bundleOptions });
  const payloadText = JSON.stringify({ manifest, files: Object.fromEntries(Object.entries(files).map(([path, content]) => [path, Buffer.from(content).toString('base64')])) });
  const pointer = mpwPointer({ version: pin.version, manifestSha256: pin.manifestSha256, payloadSha256: sha256(payloadText), ...pointerOverrides });
  return { pin, pointer, channelText: signMpwChannel(pointer, key), manifest, files, payloadText };
}

/**
 * Puts a release where a finished download is: `<configDir>/mpw/versions/<ver>-<sha12>/{channel.json, manifest.json, plugin/**}`.
 * The state file is the test's to write. Returns the release with its `root`.
 * @param {string} configDir
 * @param {Parameters<typeof buildMpwFixtureRelease>[0]} [options]
 */
export async function installMpwFixtureRelease(configDir, options = {}) {
  const release = buildMpwFixtureRelease(options);
  const root = join(configDir, 'mpw', 'versions', `${release.pin.version}-${release.pin.manifestSha256.slice(0, 12)}`);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'channel.json'), release.channelText);
  await writeFile(join(root, 'manifest.json'), release.manifest);
  for (const [path, content] of Object.entries(release.files)) {
    const target = join(root, 'plugin', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return { ...release, root };
}
