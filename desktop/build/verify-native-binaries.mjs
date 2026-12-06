/**
 * Fail packaging when the bundle lacks the native binaries of the platform it is built for.
 *
 * electron-builder copies the root node_modules as it is on the build host. npm installs only the optional
 * platform packages that match the host (os/cpu/libc in package-lock.json), so a Linux or Windows package
 * assembled on a Mac carries darwin-arm64 binaries and nothing for its own platform: it packs without error and
 * then fails on first use of sharp, the vectorizer, the Codex CLI or the history database. The missing files are
 * named here, before anything is signed.
 *
 * Names follow each package's own loader:
 *   sharp            dist/sharp.mjs requires @img/sharp-<os>-<arch>/sharp.node (glibc Linux; linuxmusl is a separate
 *                    name). The darwin and linux packages depend on @img/sharp-libvips-<os>-<arch>; win32 has none.
 *   @neplex/vectorizer  js-bindings.js requires @neplex/vectorizer-darwin-<arch>, -linux-<arch>-gnu, -win32-<arch>-msvc.
 *   @openai/codex    bin/codex.js resolves @openai/codex-<os>-<arch> and runs vendor/<triple>/bin/codex[.exe].
 *   better-sqlite3   lib/binding.js loads prebuilds/<os>-<arch>.node (linuxmusl-<arch> on musl).
 *
 * The sharp, libvips and vectorizer binaries carry the package version in their file names, so for those packages
 * the package.json is found first and the binary it declares is then checked: a package directory left without its
 * binary would otherwise pass.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { packagedAppDir } from './verify-bundled-deps.mjs';

// builder-util/out/arch.js: enum Arch { ia32 = 0, x64 = 1, armv7l = 2, arm64 = 3, universal = 4 }.
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];
const PLATFORMS = ['darwin', 'linux', 'win32'];
const ARCHES = ['x64', 'arm64'];

const CODEX_TRIPLES = {
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
};

/** The architecture name of an afterPack context: electron-builder passes the Arch enum number. */
export function archName(arch) {
  if (typeof arch === 'number' && Number.isInteger(arch) && ARCH_NAMES[arch]) return ARCH_NAMES[arch];
  if (typeof arch === 'string' && ARCH_NAMES.includes(arch)) return arch;
  throw new Error('[native-binaries] unknown target architecture: ' + String(arch));
}

/**
 * The os/arch pairs whose binaries the package must hold. A universal macOS app is the merge of an x64 and an arm64
 * build, so it needs both; every other unsupported combination is refused rather than checked against nothing.
 */
export function nativeTargets(platform, arch) {
  const name = archName(arch);
  if (!PLATFORMS.includes(platform)) throw new Error('[native-binaries] unsupported target platform: ' + String(platform));
  if (name === 'universal') {
    if (platform !== 'darwin') throw new Error('[native-binaries] a universal build exists only for darwin, not ' + platform);
    return ARCHES.map((cpu) => ({ os: platform, arch: cpu }));
  }
  if (!ARCHES.includes(name)) {
    throw new Error('[native-binaries] unsupported target architecture ' + platform + '-' + name
      + ': sharp, @neplex/vectorizer, @openai/codex and better-sqlite3 are checked for x64 and arm64 only');
  }
  return [{ os: platform, arch: name }];
}

/** Files under node_modules each declared dependency needs on one os/arch, keyed by that dependency. */
export function requiredNativeFiles({ os, arch }) {
  const key = os + '-' + arch;
  const vectorizer = os === 'linux' ? `vectorizer-linux-${arch}-gnu` : os === 'win32' ? `vectorizer-win32-${arch}-msvc` : `vectorizer-darwin-${arch}`;
  const sharp = [`@img/sharp-${key}/package.json`];
  if (os !== 'win32') sharp.push(`@img/sharp-libvips-${key}/package.json`);
  return {
    sharp,
    '@neplex/vectorizer': [`@neplex/${vectorizer}/package.json`],
    '@openai/codex': [`@openai/codex-${key}/vendor/${CODEX_TRIPLES[key]}/bin/${os === 'win32' ? 'codex.exe' : 'codex'}`],
    'better-sqlite3': [`better-sqlite3/prebuilds/${key}.node`],
  };
}

/**
 * Binaries a present platform package declares in its own package.json, relative to node_modules: vectorizer's main
 * (`require('@neplex/vectorizer-<target>')`), libvips' exports './binary', and for sharp exports './sharp.node' plus
 * the lib/*.node file that entry requires (lib/sharp-<os>-<arch>-<version>.node).
 */
function declaredBinaries(nodeModules, manifestFile) {
  const packageName = posix.dirname(manifestFile);
  const packageDir = join(nodeModules, ...packageName.split('/'));
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  } catch {
    return [packageName + '/package.json (unreadable)'];
  }
  const entry = (value) => (typeof value === 'string' ? [posix.join(packageName, value)] : [packageName + '/<entry not declared>']);
  if (packageName.startsWith('@neplex/vectorizer-')) return entry(manifest.main);
  if (packageName.startsWith('@img/sharp-libvips-')) return manifest.exports?.['./binary'] === undefined ? [] : entry(manifest.exports['./binary']);
  if (packageName.startsWith('@img/sharp-')) {
    const files = entry(manifest.exports?.['./sharp.node']);
    const libDir = join(packageDir, 'lib');
    const lib = existsSync(libDir) ? readdirSync(libDir) : [];
    if (!lib.some((name) => name.endsWith('.node'))) files.push(packageName + '/lib/*.node');
    return files;
  }
  return [];
}

/** Required native files (relative to node_modules, '/'-separated) that the packaged app lacks. */
export function missingNativeBinaries(appDir, platform, arch) {
  const manifest = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
  const declared = new Set(Object.keys(manifest.dependencies ?? {}));
  const missing = [];
  for (const target of nativeTargets(platform, arch)) {
    for (const [dependency, files] of Object.entries(requiredNativeFiles(target))) {
      if (!declared.has(dependency)) continue;
      const nodeModules = join(appDir, 'node_modules');
      for (const file of files) {
        if (!existsSync(join(nodeModules, ...file.split('/')))) {
          missing.push(file);
          continue;
        }
        if (!file.endsWith('/package.json')) continue;
        for (const binary of declaredBinaries(nodeModules, file)) {
          if (binary.includes('<') || binary.includes('*') || binary.endsWith(' (unreadable)')
            || !existsSync(join(nodeModules, ...binary.split('/')))) missing.push(binary);
        }
      }
    }
  }
  return missing;
}

export default function verifyNativeBinaries(context) {
  const appDir = packagedAppDir(context);
  const platform = context.electronPlatformName;
  const missing = missingNativeBinaries(appDir, platform, context.arch);
  const target = platform + '-' + archName(context.arch);
  if (missing.length > 0) {
    throw new Error('[native-binaries] packaged app for ' + target + ' is missing native binaries: ' + missing.join(', ')
      + '. electron-builder copied the build host\'s node_modules, and npm installs only the platform packages of the host,'
      + ' so this package would fail at runtime on ' + target + '. Build it from a node_modules installed for ' + target
      + ' (npm ci on that platform) instead of the host\'s.');
  }
  console.log('[native-binaries] ' + target + ' native binaries present in ' + appDir);
}
