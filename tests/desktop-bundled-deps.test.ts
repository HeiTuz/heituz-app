import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import afterPack from '../desktop/build/after-pack.mjs';
import verifyBundledDependencies, { missingBundledDependencies, packagedAppDir } from '../desktop/build/verify-bundled-deps.mjs';
import verifyNativeBinaries, { archName, missingNativeBinaries, nativeTargets, requiredNativeFiles } from '../desktop/build/verify-native-binaries.mjs';

function packagedApp(t, installed: string[]) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'imggen2-bundled-deps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const context = { electronPlatformName: 'darwin', appOutDir: root, packager: { appInfo: { productFilename: 'HeiTuz' } } };
  const appDir = packagedAppDir(context);
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(join(appDir, 'package.json'), JSON.stringify({ dependencies: { dotenv: '^18.0.1', '@modelcontextprotocol/sdk': '1.30.0' } }));
  for (const name of installed) {
    const dir = join(appDir, 'node_modules', ...name.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, 'package.json'), '{}');
  }
  return { context, appDir };
}

test('fails the package when node_modules was omitted (desktop-v3.20.0..v3.23.1 regression)', (t) => {
  const { context } = packagedApp(t, []);
  assert.throws(() => verifyBundledDependencies(context), /missing production dependencies: dotenv, @modelcontextprotocol\/sdk/);
});

test('passes when every declared dependency, including scoped ones, is bundled', (t) => {
  const { context, appDir } = packagedApp(t, ['dotenv', '@modelcontextprotocol/sdk']);
  assert.deepEqual(missingBundledDependencies(appDir), []);
  assert.doesNotThrow(() => verifyBundledDependencies(context));
});

test('resolves Resources/app for Windows and Linux layouts', () => {
  const appDir = packagedAppDir({ electronPlatformName: 'win32', appOutDir: '/out/win-unpacked' });
  assert.equal(appDir, join('/out/win-unpacked', 'resources', 'app'));
});

// afterPack context.arch is electron-builder's Arch enum (builder-util/out/arch.js): x64 = 1, arm64 = 3, universal = 4.
const ARCH = { ia32: 0, x64: 1, armv7l: 2, arm64: 3, universal: 4 } as const;
const NATIVE_DEPENDENCIES = { sharp: '^0.35.3', '@neplex/vectorizer': '0.1.0', '@openai/codex': '0.158.0', 'better-sqlite3': '^13.0.3', dotenv: '^18.0.1' };

/** A packaged app whose node_modules holds exactly the given files (relative, '/'-separated). */
function nativeApp(t, electronPlatformName: string, arch: number, files: string[]) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'imggen2-native-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const context = { electronPlatformName, arch, appOutDir: root, packager: { appInfo: { productFilename: 'HeiTuz' } } };
  const appDir = packagedAppDir(context);
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(join(appDir, 'package.json'), JSON.stringify({ dependencies: NATIVE_DEPENDENCIES }));
  const write = (file: string, body: string) => {
    const path = join(appDir, 'node_modules', ...file.split('/'));
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, body);
  };
  for (const file of files) {
    const platformPackage = platformPackageFiles(file);
    if (!platformPackage) { write(file, '{}'); continue; }
    for (const [name, body] of Object.entries(platformPackage)) write(name, body);
  }
  return { context, appDir };
}

/** A sharp, libvips or vectorizer platform package laid out as npm ships it: its manifest and the binary it names. */
function platformPackageFiles(file: string): Record<string, string> | undefined {
  const match = /^(@img\/sharp-libvips-|@img\/sharp-|@neplex\/vectorizer-)([^/]+)\/package\.json$/.exec(file);
  if (!match) return undefined;
  const [, prefix, target] = match;
  const name = prefix + target;
  if (prefix === '@neplex/vectorizer-') {
    return { [file]: JSON.stringify({ main: `vectorizer.${target}.node` }), [`${name}/vectorizer.${target}.node`]: '' };
  }
  if (prefix === '@img/sharp-libvips-') {
    return { [file]: JSON.stringify({ exports: { './binary': './lib/libvips-cpp.8.18.7.so' } }), [`${name}/lib/libvips-cpp.8.18.7.so`]: '' };
  }
  return { [file]: JSON.stringify({ exports: { './sharp.node': './index.cjs' } }), [`${name}/index.cjs`]: '',
    [`${name}/lib/sharp-${target}-0.35.5.node`]: '' };
}

// The file each loader opens for that platform, as named in package-lock.json and the packages' loader sources.
const NATIVE_FILES: Record<string, string[]> = {
  'darwin-arm64': ['@img/sharp-darwin-arm64/package.json', '@img/sharp-libvips-darwin-arm64/package.json',
    '@neplex/vectorizer-darwin-arm64/package.json', '@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex',
    'better-sqlite3/prebuilds/darwin-arm64.node'],
  'linux-x64': ['@img/sharp-linux-x64/package.json', '@img/sharp-libvips-linux-x64/package.json',
    '@neplex/vectorizer-linux-x64-gnu/package.json', '@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
    'better-sqlite3/prebuilds/linux-x64.node'],
  'linux-arm64': ['@img/sharp-linux-arm64/package.json', '@img/sharp-libvips-linux-arm64/package.json',
    '@neplex/vectorizer-linux-arm64-gnu/package.json', '@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/bin/codex',
    'better-sqlite3/prebuilds/linux-arm64.node'],
  'win32-x64': ['@img/sharp-win32-x64/package.json', '@neplex/vectorizer-win32-x64-msvc/package.json',
    '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe', 'better-sqlite3/prebuilds/win32-x64.node'],
};
const TARGETS = [['darwin', ARCH.arm64], ['linux', ARCH.x64], ['linux', ARCH.arm64], ['win32', ARCH.x64]] as const;

for (const [platform, arch] of TARGETS) {
  const key = platform + '-' + archName(arch);
  test('passes a ' + key + ' package that holds its own native binaries', (t) => {
    const { context, appDir } = nativeApp(t, platform, arch, NATIVE_FILES[key]!);
    assert.deepEqual(missingNativeBinaries(appDir, platform, arch), []);
    assert.doesNotThrow(() => verifyNativeBinaries(context));
  });

  // A package for another platform built on this Mac carries the Mac's binaries only; the Mac package itself fails when they are gone.
  test('fails a ' + key + ' package that lacks them' + (key === 'darwin-arm64' ? '' : ', as one assembled from a darwin-arm64 host node_modules does'), (t) => {
    const { context, appDir } = nativeApp(t, platform, arch, key === 'darwin-arm64' ? [] : NATIVE_FILES['darwin-arm64']!);
    assert.deepEqual(missingNativeBinaries(appDir, platform, arch), NATIVE_FILES[key]);
    assert.throws(() => verifyNativeBinaries(context), (error: Error) => {
      assert.match(error.message, new RegExp('^\\[native-binaries\\] packaged app for ' + key + ' is missing native binaries: '));
      for (const file of NATIVE_FILES[key]!) assert.ok(error.message.includes(file), file);
      assert.match(error.message, /copied the build host's node_modules/);
      return true;
    });
  });
}

test('names only the one binary that is missing', (t) => {
  const files = NATIVE_FILES['linux-x64']!.filter((file) => !file.startsWith('better-sqlite3/'));
  const { appDir } = nativeApp(t, 'linux', ARCH.x64, files);
  assert.deepEqual(missingNativeBinaries(appDir, 'linux', ARCH.x64), ['better-sqlite3/prebuilds/linux-x64.node']);
});

test('names the binary a platform package declares when the package is there without it', (t) => {
  const { appDir } = nativeApp(t, 'linux', ARCH.x64, NATIVE_FILES['linux-x64']!);
  const nodeModules = join(appDir, 'node_modules');
  fs.rmSync(join(nodeModules, '@img', 'sharp-linux-x64', 'lib'), { recursive: true });
  fs.rmSync(join(nodeModules, '@img', 'sharp-libvips-linux-x64', 'lib', 'libvips-cpp.8.18.7.so'));
  fs.rmSync(join(nodeModules, '@neplex', 'vectorizer-linux-x64-gnu', 'vectorizer.linux-x64-gnu.node'));
  assert.deepEqual(missingNativeBinaries(appDir, 'linux', ARCH.x64), ['@img/sharp-linux-x64/lib/*.node',
    '@img/sharp-libvips-linux-x64/lib/libvips-cpp.8.18.7.so', '@neplex/vectorizer-linux-x64-gnu/vectorizer.linux-x64-gnu.node']);
});

test('accepts the platform packages installed on this machine', (t) => {
  // The real darwin-arm64 packages in the repository's node_modules, as electron-builder copies them on this Mac.
  const nodeModules = join(import.meta.dirname, '..', 'node_modules');
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !fs.existsSync(join(nodeModules, '@img', 'sharp-darwin-arm64'))) {
    t.skip('needs the darwin-arm64 node_modules');
    return;
  }
  assert.deepEqual(missingNativeBinaries(join(nodeModules, '..'), 'darwin', ARCH.arm64), []);
});

test('needs both macOS architectures for a universal app and refuses other architectures and platforms', (t) => {
  const arm = NATIVE_FILES['darwin-arm64']!;
  const { appDir } = nativeApp(t, 'darwin', ARCH.universal, arm);
  assert.deepEqual(missingNativeBinaries(appDir, 'darwin', ARCH.universal), arm.map((file) => file.replaceAll('arm64', 'x64').replace('aarch64', 'x86_64')));
  assert.deepEqual(nativeTargets('darwin', ARCH.universal), [{ os: 'darwin', arch: 'x64' }, { os: 'darwin', arch: 'arm64' }]);
  assert.throws(() => nativeTargets('linux', ARCH.universal), /universal build exists only for darwin/);
  assert.throws(() => nativeTargets('linux', ARCH.armv7l), /unsupported target architecture linux-armv7l/);
  assert.throws(() => nativeTargets('win32', ARCH.ia32), /unsupported target architecture win32-ia32/);
  assert.throws(() => nativeTargets('mas', ARCH.arm64), /unsupported target platform: mas/);
  assert.throws(() => archName(undefined), /unknown target architecture: undefined/);
  assert.throws(() => archName(9), /unknown target architecture: 9/);
});

test('checks only the native packages the app declares', (t) => {
  const { appDir } = nativeApp(t, 'linux', ARCH.x64, []);
  fs.writeFileSync(join(appDir, 'package.json'), JSON.stringify({ dependencies: { dotenv: '^18.0.1', 'better-sqlite3': '^13.0.3' } }));
  assert.deepEqual(missingNativeBinaries(appDir, 'linux', ARCH.x64), ['better-sqlite3/prebuilds/linux-x64.node']);
});

test('runs in afterPack after the dependency and product checks', async (t) => {
  const { context, appDir } = nativeApp(t, 'linux', ARCH.x64, [...NATIVE_FILES['darwin-arm64']!, 'dotenv/package.json']);
  for (const name of Object.keys(NATIVE_DEPENDENCIES)) {
    fs.mkdirSync(join(appDir, 'node_modules', ...name.split('/')), { recursive: true });
    fs.writeFileSync(join(appDir, 'node_modules', ...name.split('/'), 'package.json'), '{}');
  }
  fs.writeFileSync(join(appDir, 'package.json'), JSON.stringify({ dependencies: NATIVE_DEPENDENCIES, imggen2: { distribution: 'product' } }));
  await assert.rejects(afterPack(context), /\[native-binaries\] packaged app for linux-x64 is missing native binaries/);
});

test('the package versions on record name the same platform packages', () => {
  // package-lock.json is where npm took these names from; a renamed platform package must show up here first.
  const lock = JSON.parse(fs.readFileSync(join(import.meta.dirname, '..', 'package-lock.json'), 'utf8')) as { packages: Record<string, { optionalDependencies?: Record<string, string> }> };
  const optional = (name: string) => Object.keys(lock.packages['node_modules/' + name]?.optionalDependencies ?? {});
  for (const key of ['darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64']) {
    const [os, arch] = key.split('-') as [string, string];
    const files = requiredNativeFiles({ os, arch });
    for (const file of files.sharp!) assert.ok(optional('sharp').includes(file.split('/').slice(0, 2).join('/')), file);
    for (const file of files['@neplex/vectorizer']!) assert.ok(optional('@neplex/vectorizer').includes(file.split('/').slice(0, 2).join('/')), file);
    for (const file of files['@openai/codex']!) assert.ok(optional('@openai/codex').includes(file.split('/').slice(0, 2).join('/')), file);
  }
});
