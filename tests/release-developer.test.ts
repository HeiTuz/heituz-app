import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import afterPack from '../desktop/build/after-pack.mjs';
import { readMacExpectations } from '../desktop/scripts/verify-mac-signature.mjs';
import { runDeveloperRelease } from '../scripts/release/run-developer-release.mjs';

const VERSION = '9.8.7-local.202611170123';
const TEAM = 'TEAM123456';
const ID = '12345678-90ab-4def-8234-567890abcdef';
const HASH = 'a'.repeat(40);
const APP = 'HeiTuz.app';
const ZIP = `HeiTuz-${VERSION}-mac-arm64.zip`;
const UPDATE_YAML = 'provider: generic\nurl: http://127.0.0.1/\nupdaterCacheDirName: heituz-updater\n';
const OLD_MANIFEST = 'version: old\n';
const SUCCESS = { status: 0, stdout: '' };
const submitted = JSON.stringify({ id: ID });
const accepted = JSON.stringify({ id: ID, status: 'Accepted' });
const invalid = JSON.stringify({ id: ID, status: 'Invalid' });
const log = '{"issues":[{"message":"Unsigned sidecar"}]}';
const { expectedAppId } = readMacExpectations();
const sha = (bytes: string | Buffer, algorithm: string, encoding: 'hex' | 'base64') =>
  createHash(algorithm).update(bytes).digest(encoding);
const updateFile = (app: string) => join(app, 'Contents/Resources/app-update.yml');
const signStateFile = (app: string) => join(app, 'Contents/fixture-sign-state.json');
const signState = { cdHash: HASH, stapled: false };

function tempRoot(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'imggen2-developer-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

function createApp(path: string, state = signState) {
  mkdirSync(join(path, 'Contents/MacOS'), { recursive: true });
  mkdirSync(dirname(updateFile(path)), { recursive: true });
  writeFileSync(join(path, 'Contents/MacOS/HeiTuz'), 'fixture arm64 binary');
  writeFileSync(join(path, 'Contents/Info.plist'), 'fixture plist');
  writeFileSync(updateFile(path), UPDATE_YAML);
  writeFileSync(signStateFile(path), JSON.stringify(state));
}

type NativeRunner = NonNullable<NonNullable<Parameters<typeof runDeveloperRelease>[1]>['run']>;
type NativeResult = ReturnType<NativeRunner>;
type Override = { step: string; result?: NativeResult; at?: () => void };

function fakeArchive(args: string[], extractOverride?: Partial<typeof signState>) {
  if (args[0] === '-x') {
    const [, , zip, folder] = args;
    const archived = JSON.parse(readFileSync(zip, 'utf8'));
    createApp(join(folder, APP), { ...archived, ...extractOverride });
  } else {
    const [app, zip] = args.slice(-2);
    writeFileSync(zip, readFileSync(signStateFile(app)));
  }
  return SUCCESS;
}

function fakeVerifier(cmd: string, args: string[], subject: string) {
  const app = subject.slice(0, subject.lastIndexOf('/' + APP) + APP.length + 1);
  const state = JSON.parse(readFileSync(signStateFile(app), 'utf8'));
  if (cmd === 'codesign' && args.includes('-dv')) {
    return { ...SUCCESS, stderr: `Authority=Developer ID Application: Example (${TEAM})\nTeamIdentifier=${TEAM}\n`
      + `CodeDirectory flags=0x10000(runtime)\nTimestamp=Nov 17, 2026\nCDHash=${state.cdHash}` };
  }
  if (cmd === 'PlistBuddy') {
    const fields = { CFBundleIdentifier: expectedAppId, CFBundleShortVersionString: VERSION,
      CFBundleVersion: VERSION, CFBundleExecutable: 'HeiTuz' };
    return { ...SUCCESS, stdout: fields[args[1].slice('Print :'.length)] };
  }
  if (cmd === 'lipo') return { ...SUCCESS, stdout: 'arm64' };
  if (cmd === 'codesign' && args.includes('--strict') && args.includes('--deep')) return SUCCESS;
  if (cmd === 'spctl') return { ...SUCCESS, status: state.stapled ? 0 : 1 };
  if (cmd === 'xcrun' && args[0] === 'stapler') {
    if (args[1] === 'validate') return { ...SUCCESS, status: state.stapled ? 0 : 1 };
    if (args[1] === 'staple') {
      writeFileSync(signStateFile(app), JSON.stringify({ ...state, stapled: true }));
      return SUCCESS;
    }
  }
  throw new Error('Unexpected command: ' + cmd + ' ' + args.join(' '));
}

function stepFor(cmd: string, args: string[], original: string) {
  const subject = args.at(-1) ?? '';
  const target = subject.startsWith(original) ? 'original' : 'extracted';
  if (cmd === 'xcrun' && args[0] === 'notarytool') return args[1];
  if (cmd === 'xcrun' && args[0] === 'stapler') return args[1] + ':' + target;
  if (cmd === 'ditto') {
    if (args[0] === '-x') return 'extract';
    return basename(subject) === 'submission.zip' ? 'zip:submission' : 'zip:feed';
  }
  return (cmd === 'codesign' ? (args[0] === '-dv' ? 'signature' : 'strict') : cmd) + ':' + target;
}

function fixture(t: TestContext, overrides: Override[] = []) {
  const root = tempRoot(t);
  const appPath = join(root, APP);
  const feedDir = join(root, 'feed');
  const workDir = join(root, 'work.noindex');
  const manifestPath = join(feedDir, 'latest-mac.yml');
  const zipPath = join(feedDir, ZIP);
  createApp(appPath);
  mkdirSync(feedDir);
  writeFileSync(manifestPath, OLD_MANIFEST);
  const input = { appPath, feedDir, version: VERSION, workDir };
  const env = { APPLE_TEAM_ID: TEAM, APPLE_KEYCHAIN_PROFILE: 'fixture-profile', APPLE_KEYCHAIN: join(root, 'fixture.keychain-db') };
  const steps: string[] = [];
  const calls: { step: string; args: string[]; timeout?: number }[] = [];
  const run: NativeRunner = (command, args, options) => {
    assert.equal(readFileSync(manifestPath, 'utf8'), OLD_MANIFEST, 'native checks run before the new manifest is visible');
    assert.equal(options.env, env);
    const cmd = basename(command);
    const step = stepFor(cmd, args, appPath);
    calls.push({ step, args, timeout: options.timeout });
    steps.push(step);
    const override = overrides.find((entry) => entry.step === step);
    override?.at?.();
    if (override?.result) return override.result;
    if (cmd === 'ditto') return fakeArchive(args);
    if (args[0] === 'notarytool') {
      const responses = { submit: submitted, wait: accepted, log };
      assert.ok(step in responses);
      return { ...SUCCESS, stdout: responses[step] };
    }
    return fakeVerifier(cmd, args, args.at(-1) ?? '');
  };
  return { input, env, run, calls, steps, zipPath, manifestPath,
    start: () => runDeveloperRelease(input, { env, run }),
    receipt: () => JSON.parse(readFileSync(join(workDir, 'notary-receipt.json'), 'utf8')),
    preserved: () => {
      assert.equal(readFileSync(manifestPath, 'utf8'), OLD_MANIFEST);
      assert.deepEqual(readdirSync(feedDir), ['latest-mac.yml']);
    },
  };
}

test('notarizes one submission and publishes the verified stapled archive and its hash', async (t) => {
  const f = fixture(t);
  const zip = join(f.input.workDir, 'submission.zip');
  const checkReceipt = () => {
    assert.deepEqual(f.receipt(), { id: ID, appPath: f.input.appPath, submissionZip: zip,
      sha256: sha(readFileSync(zip), 'sha256', 'hex'), cdHash: HASH });
  };
  const result = await runDeveloperRelease(f.input, { env: f.env, run: (cmd, args, opts) => {
    if (args[0] === 'notarytool' && args[1] === 'wait') checkReceipt();
    return f.run(cmd, args, opts);
  } });
  checkReceipt();
  assert.deepEqual(f.steps.filter((step) => !/^(PlistBuddy|lipo|strict):/.test(step)), [
    'signature:original', 'zip:submission', 'submit', 'wait', 'signature:original',
    'staple:original', 'validate:original', 'signature:original', 'spctl:original',
    'zip:feed', 'extract', 'signature:extracted', 'spctl:extracted', 'validate:extracted',
  ]);
  const credentials = ['--keychain-profile', f.env.APPLE_KEYCHAIN_PROFILE, '--keychain', f.env.APPLE_KEYCHAIN];
  assert.deepEqual(f.calls.find(({ step }) => step === 'submit')?.args,
    ['notarytool', 'submit', zip, '--no-wait', '--output-format', 'json', ...credentials]);
  assert.deepEqual(f.calls.find(({ step }) => step === 'wait')?.args,
    ['notarytool', 'wait', ID, '--timeout', '1h', '--output-format', 'json', ...credentials]);
  assert.ok(f.calls.find(({ step }) => step === 'wait')?.timeout);

  const archive = readFileSync(f.zipPath);
  assert.equal(JSON.parse(archive.toString()).stapled, true);
  assert.equal(JSON.parse(readFileSync(zip, 'utf8')).stapled, false);
  const manifest = parse(readFileSync(f.manifestPath, 'utf8'));
  const sha512 = sha(archive, 'sha512', 'base64');
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.path, ZIP);
  assert.equal(manifest.sha512, sha512);
  assert.deepEqual(manifest.files, [{ url: ZIP, sha512, size: archive.length }]);
  assert.deepEqual(result, { receipt: f.receipt(), zipPath: f.zipPath, manifestPath: f.manifestPath });
});

const failures: [string, string, NativeResult, RegExp][] = [
  ['malformed submit JSON', 'submit', { ...SUCCESS, stdout: '{' }, /submit.*invalid JSON/],
  ['missing submission UUID', 'submit', { ...SUCCESS, stdout: '{"id":"not-a-uuid"}' }, /submission UUID/],
  ['nonzero submit with UUID', 'submit', { status: 1, stdout: submitted }, /submit.*status 1/],
  ['nonzero wait with Accepted', 'wait', { status: 1, stdout: accepted }, /wait.*status 1/],
  ['signaled wait with Accepted', 'wait', { status: null, signal: 'SIGTERM', stdout: accepted }, /wait.*signal SIGTERM/],
  ['malformed wait JSON', 'wait', { ...SUCCESS, stdout: 'garbled' }, /wait.*invalid JSON/],
  ['unexpected wait UUID', 'wait', { ...SUCCESS, stdout: accepted.replace('12345678', '22345678') }, /different submission UUID/],
  ['unapproved submission', 'wait', { ...SUCCESS, stdout: accepted.replace('Accepted', 'In Progress') }, /did not accept/],
  ['failed stapling', 'staple:original', { status: 1 }, /stapler staple/],
  ['failed staple validation', 'validate:original', { status: 1 }, /stapler validate/],
  ['failed distribution check', 'spctl:original', { status: 1 }, /distribution verification.*gatekeeper/],
  ['failed extraction', 'extract', { status: 1 }, /ditto extract/],
  ['failed exported ticket check', 'validate:extracted', { status: 1 }, /distribution verification.*staple/],
];
for (const [name, step, result, failure] of failures) {
  test(name + ' preserves the prior feed', async (t) => {
    const f = fixture(t, [{ step, result }]);
    await assert.rejects(f.start(), failure);
    f.preserved();
    assert.ok(f.steps.includes(step));
    if (step !== 'submit' || name === 'nonzero submit with UUID') assert.equal(f.receipt().id, ID);
  });
}

test('saves the Invalid submission log and receipt without stapling or publishing', async (t) => {
  const f = fixture(t, [{ step: 'wait', result: { status: 1, stdout: invalid } }]);
  delete f.env.APPLE_KEYCHAIN;
  await assert.rejects(f.start(), /Invalid.*notary-log\.json/);
  assert.equal(f.receipt().id, ID);
  assert.equal(readFileSync(join(f.input.workDir, 'notary-log.json'), 'utf8'), log);
  assert.deepEqual(f.calls.at(-1)?.args, ['notarytool', 'log', ID, '--keychain-profile', f.env.APPLE_KEYCHAIN_PROFILE]);
  f.preserved();
});

test('refuses to submit an app without the updater configuration', async (t) => {
  const f = fixture(t);
  rmSync(updateFile(f.input.appPath));
  await assert.rejects(f.start(), /app-update\.yml/);
  assert.deepEqual(f.calls, []);
  f.preserved();
});

test('refuses a work directory inside the feed reached through a symlink', async (t) => {
  const f = fixture(t);
  const alias = join(dirname(f.input.feedDir), 'feed-alias');
  symlinkSync(f.input.feedDir, alias, 'dir');
  f.input.workDir = join(alias, 'notary');
  await assert.rejects(f.start(), /separate feed and work directories/);
  assert.deepEqual(f.calls, []);
  f.preserved();
});

test('refuses to staple after the app CDHash changes during the Apple wait', async (t) => {
  const f = fixture(t, [{ step: 'wait', at: () =>
    writeFileSync(signStateFile(f.input.appPath), JSON.stringify({ ...signState, cdHash: 'b'.repeat(40) })) }]);
  await assert.rejects(f.start(), /before stapling CDHash/);
  assert.ok(!f.steps.includes('staple:original'));
  f.preserved();
});

test('rejects a valid extracted app whose CDHash differs from the submitted app', async (t) => {
  const f = fixture(t);
  await assert.rejects(runDeveloperRelease(f.input, { env: f.env, run: (cmd, args, opts) => {
    const result = f.run(cmd, args, opts);
    return basename(cmd) === 'ditto' && args[0] === '-x' ? fakeArchive(args, { cdHash: 'b'.repeat(40) }) : result;
  } }), /Extracted app CDHash/);
  f.preserved();
});

test('preserves the existing manifest and ZIP on an early or late name collision', async (t) => {
  const early = fixture(t);
  writeFileSync(early.zipPath, 'already published');
  await assert.rejects(early.start(), /already exists/);
  assert.deepEqual(early.calls, []);
  const late = fixture(t, [{ step: 'validate:extracted', at: () => writeFileSync(late.zipPath, 'already published') }]);
  await assert.rejects(late.start(), { code: 'EEXIST' });
  for (const f of [early, late]) {
    assert.equal(readFileSync(f.zipPath, 'utf8'), 'already published');
    assert.equal(readFileSync(f.manifestPath, 'utf8'), OLD_MANIFEST);
    assert.deepEqual(readdirSync(f.input.feedDir).sort(), [ZIP, 'latest-mac.yml'].sort());
  }
});

test('afterPack writes the Developer ID updater configuration after package checks and before signing', async (t) => {
  const appOutDir = tempRoot(t);
  const app = join(appOutDir, APP);
  const manifest = join(app, 'Contents/Resources/app/package.json');
  mkdirSync(dirname(manifest), { recursive: true });
  const packager = { appInfo: { productFilename: 'HeiTuz' }, forceCodeSigning: true };
  const context = { appOutDir, arch: 3, electronPlatformName: 'darwin', packager };
  const previousMode = process.env.IMGGEN2_SIGNING_MODE;
  const previousDiscovery = process.env.CSC_IDENTITY_AUTO_DISCOVERY;
  try {
    process.env.IMGGEN2_SIGNING_MODE = 'developer-id';
    process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    writeFileSync(manifest, '{}');
    await assert.rejects(afterPack(context), /lacks imggen2\.distribution=product/);
    assert.ok(!existsSync(updateFile(app)));
    writeFileSync(manifest, '{"imggen2":{"distribution":"product"}}');
    await assert.rejects(afterPack(context), /forced signing conflicts with unsigned override/);
    assert.equal(readFileSync(updateFile(app), 'utf8'), UPDATE_YAML);
    rmSync(updateFile(app));
    delete process.env.IMGGEN2_SIGNING_MODE;
    packager.forceCodeSigning = false;
    await afterPack(context);
    assert.ok(!existsSync(updateFile(app)));
  } finally {
    if (previousMode === undefined) delete process.env.IMGGEN2_SIGNING_MODE;
    else process.env.IMGGEN2_SIGNING_MODE = previousMode;
    if (previousDiscovery === undefined) delete process.env.CSC_IDENTITY_AUTO_DISCOVERY;
    else process.env.CSC_IDENTITY_AUTO_DISCOVERY = previousDiscovery;
  }
});

test('the build CLI rejects unsafe Developer ID arguments before building', (t) => {
  const root = tempRoot(t);
  const shell = join(import.meta.dirname, '../scripts/release/build-local.sh');
  const env = { ...process.env, HOME: root, IMGGEN2_SIGN_IDENTITY: HASH, APPLE_TEAM_ID: TEAM, APPLE_KEYCHAIN_PROFILE: 'fixture' };
  const args = ['--signing', 'developer-id', '--ref', 'must-not-resolve'];
  const options = [
    { rest: [], overrides: {}, message: /explicit --feed/ },
    { rest: ['--feed', root, '--install', ''], overrides: {}, message: /does not allow --install/ },
    { rest: ['--feed', root], overrides: { IMGGEN2_SIGN_IDENTITY: 'Developer ID' }, message: /40-character/ },
    { rest: ['--feed', root], overrides: { APPLE_TEAM_ID: '' }, message: /APPLE_TEAM_ID/ },
    { rest: ['--feed', root], overrides: { APPLE_KEYCHAIN_PROFILE: '' }, message: /APPLE_KEYCHAIN_PROFILE/ },
  ];
  for (const { rest, overrides, message } of options) {
    const result = spawnSync('bash', [shell, ...args, ...rest], { env: { ...env, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
  }
});

test('the build CLI rejects bad edition arguments before building', (t) => {
  const root = tempRoot(t);
  const shell = join(import.meta.dirname, '../scripts/release/build-local.sh');
  const env = { ...process.env, HOME: root, IMGGEN2_SIGN_IDENTITY: HASH, APPLE_TEAM_ID: TEAM, APPLE_KEYCHAIN_PROFILE: 'fixture' };
  const cases = [
    { args: ['--distribution', 'beta'], message: /unknown distribution/ },
    { args: ['--distribution', 'development', '--feed', root], message: /--feed is not allowed/ },
    { args: ['--feed', join(root, 'HeiTuz-releases/feed-development')], message: /must not write to .*feed-development/ },
    { args: ['--signing', 'developer-id', '--distribution', 'development'], message: /only the product edition/ },
  ];
  for (const { args, message } of cases) {
    const result = spawnSync('bash', [shell, ...args, '--ref', 'must-not-resolve'], { env, encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
  }
  const accepted = spawnSync('bash', [shell, '--distribution', 'development', '--ref', 'must-not-resolve'], { env, encoding: 'utf8' });
  assert.match(accepted.stderr, /Needed a single revision/);
});

test('the build CLI refuses to install while the data folder still has its old name', (t) => {
  const shell = join(import.meta.dirname, '../scripts/release/build-local.sh');
  const run = (folders: string[]) => {
    const root = tempRoot(t);
    for (const folder of folders) mkdirSync(join(root, 'Library/Application Support', folder), { recursive: true });
    return spawnSync('bash', [shell, '--install', join(root, 'Applications'), '--ref', 'must-not-resolve'], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
  };
  const blocked = run(['ImgGen2']);
  assert.equal(blocked.status, 5, blocked.stderr);
  assert.match(blocked.stderr, /Application Support\/ImgGen2/);
  // Moved (only the new folder), both present, or a machine that never had the old one: the guard stays out of the way.
  for (const folders of [['HeiTuz'], ['HeiTuz', 'ImgGen2'], []]) {
    const passed = run(folders);
    assert.notEqual(passed.status, 5, passed.stderr);
    assert.match(passed.stderr, /Needed a single revision/);
  }
});

test('the build CLI accepts the actual local update feed for Developer ID', (t) => {
  const root = tempRoot(t);
  const shell = join(import.meta.dirname, '../scripts/release/build-local.sh');
  const result = spawnSync('bash', [shell, '--signing', 'developer-id', '--ref', 'must-not-resolve',
    '--feed', join(root, 'HeiTuz-releases/feed')], {
    env: { ...process.env, HOME: root, IMGGEN2_SIGN_IDENTITY: HASH,
      APPLE_TEAM_ID: TEAM, APPLE_KEYCHAIN_PROFILE: 'fixture' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 2, result.stderr);
  assert.match(result.stderr, /Needed a single revision/);
});

test('the notarization CLI requires credentials before touching the bundle or feed', (t) => {
  const root = tempRoot(t);
  const cli = join(import.meta.dirname, '../scripts/release/run-developer-release.mjs');
  const result = spawnSync(process.execPath, [cli, join(root, APP), join(root, 'feed'), VERSION, join(root, 'work')],
    { env: { ...process.env, APPLE_TEAM_ID: TEAM, APPLE_KEYCHAIN_PROFILE: '' }, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /APPLE_TEAM_ID and APPLE_KEYCHAIN_PROFILE are required/);
  assert.deepEqual(readdirSync(root), []);
});
