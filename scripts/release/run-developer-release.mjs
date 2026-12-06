#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, createReadStream, linkSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_APP_UPDATE_YAML } from '../../desktop/build/after-pack.mjs';
import { probe, readMacExpectations, verifyMacSignature } from '../../desktop/scripts/verify-mac-signature.mjs';
import { feedManifest } from './write-feed-manifest.mjs';

const APP_NAME = 'HeiTuz.app';
const XCRUN = '/usr/bin/xcrun';
const DITTO = '/usr/bin/ditto';
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const MINUTE = 60_000;

function commandFailure(label, result) {
  return new Error(label + ' failed ('
    + (result.signal ? 'signal ' + result.signal : 'status ' + (result.status ?? 'unavailable')) + ')');
}

function requireSuccess(label, result) {
  if (!result.ok) throw commandFailure(label, result);
}

function parseNotaryResponse(label, result) {
  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    requireSuccess(label, result);
    throw new Error(label + ' returned invalid JSON');
  }
  if (!data || typeof data.id !== 'string' || !UUID.test(data.id)) {
    requireSuccess(label, result);
    throw new Error(label + ' did not return a submission UUID');
  }
  return data;
}

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

function verifyApp(appPath, options, run) {
  const yaml = join(appPath, 'Contents/Resources/app-update.yml');
  if (!lstatSync(yaml, { throwIfNoEntry: false })?.isFile() || readFileSync(yaml, 'utf8') !== LOCAL_APP_UPDATE_YAML) {
    throw new Error('Missing or unexpected app-update.yml in ' + appPath);
  }
  const report = verifyMacSignature(appPath, options, run);
  if (!report.ok) {
    const failures = report.checks.filter((check) => !check.ok);
    throw new Error(options.assessment + ' verification failed for ' + appPath + ': '
      + failures.map(({ name, detail }) => name + (detail ? ': ' + detail : '')).join('; '));
  }
  return report.cdHash.toLowerCase();
}

function requireSameApp(actual, expected, label) {
  if (actual !== expected) throw new Error(label + ' CDHash does not match the submitted app');
}

function requestNotarization(submission, workDir, credentials, run) {
  const notary = (args, timeout = 5 * MINUTE) => probe(XCRUN, ['notarytool', ...args, ...credentials], run, { timeout });
  const submit = notary(['submit', submission.submissionZip, '--no-wait', '--output-format', 'json'], 65 * MINUTE);
  const { id } = parseNotaryResponse('notarytool submit (submission unconfirmed without UUID)', submit);
  const receipt = { id, ...submission };
  writeFileSync(join(workDir, 'notary-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  requireSuccess('notarytool submit ' + id, submit);

  const wait = notary(['wait', id, '--timeout', '1h', '--output-format', 'json'], 65 * MINUTE);
  if (wait.signal) requireSuccess('notarytool wait ' + id, wait);
  const response = parseNotaryResponse('notarytool wait ' + id, wait);
  if (response.id.toLowerCase() !== id.toLowerCase()) throw new Error('notarytool wait returned a different submission UUID');
  if (response.status === 'Invalid') {
    const log = notary(['log', id]);
    const logPath = join(workDir, log.ok ? 'notary-log.json' : 'notary-log-error.txt');
    writeFileSync(logPath, log.ok ? log.stdout : commandFailure('notarytool log ' + id, log).message + '\n');
    throw new Error('notarytool rejected ' + id + ' (Invalid); see ' + logPath);
  }
  requireSuccess('notarytool wait ' + id, wait);
  if (response.status !== 'Accepted') throw new Error('notarytool did not accept ' + id);
  return receipt;
}

function makeZip(appPath, zipPath, run) {
  requireSuccess('ditto archive', probe(DITTO, ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath], run));
  const file = lstatSync(zipPath, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size) throw new Error('No regular ZIP archive at ' + zipPath);
  return file.size;
}

function verifyExport(zipPath, workDir, options, cdHash, run) {
  const extract = mkdtempSync(join(workDir, 'extract-'));
  try {
    requireSuccess('ditto extract', probe(DITTO, ['-x', '-k', zipPath, extract], run));
    const exportedHash = verifyApp(join(extract, APP_NAME), { ...options, assessment: 'distribution' }, run);
    requireSameApp(exportedHash, cdHash, 'Extracted app');
  } finally {
    rmSync(extract, { recursive: true, force: true });
  }
}

function publishFeed(feedDir, zipName, zipPath, manifest) {
  mkdirSync(feedDir, { recursive: true });
  const stage = mkdtempSync(join(feedDir, '.developer-release-'));
  const stagedZip = join(stage, zipName);
  const stagedManifest = join(stage, 'latest-mac.yml');
  try {
    copyFileSync(zipPath, stagedZip);
    writeFileSync(stagedManifest, manifest);
    // The hard link fails if this version already exists, including a concurrent collision.
    linkSync(stagedZip, join(feedDir, zipName));
    renameSync(stagedManifest, join(feedDir, 'latest-mac.yml'));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function canonicalPath(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  return join(canonicalPath(dirname(path)), basename(path));
}

function releasePaths({ appPath, feedDir, version, workDir }) {
  if (![appPath, feedDir, workDir].every((path) => typeof path === 'string' && path.trim())
      || typeof version !== 'string' || !/^\d+\.\d+\.\d+-local\.\d{12}$/.test(version)) {
    throw new Error('Expected app path, explicit feed directory, stamped local version and new work directory');
  }
  const app = resolve(appPath);
  const [bundle, feed, work] = [app, resolve(feedDir), resolve(workDir)].map(canonicalPath);
  const inside = (path, parent) => {
    const rel = relative(parent, path);
    return rel !== '..' && !rel.startsWith('..' + sep);
  };
  if (basename(app) !== APP_NAME || inside(feed, bundle) || inside(work, bundle)
      || inside(work, feed) || inside(feed, work)) {
    throw new Error('Expected a HeiTuz.app and separate feed and work directories outside the bundle');
  }
  return { app, feed, work, zipName: `HeiTuz-${version}-mac-arm64.zip` };
}

/**
 * @param {{appPath: string, feedDir: string, version: string, workDir: string}} input
 * @param {{env?: NodeJS.ProcessEnv, run?: Parameters<typeof probe>[2]}} ports
 */
export async function runDeveloperRelease(input, { env = process.env, run = spawnSync } = {}) {
  const { app, feed, work, zipName } = releasePaths(input);
  const { version } = input;
  const { APPLE_TEAM_ID: team, APPLE_KEYCHAIN_PROFILE: profile, APPLE_KEYCHAIN: keychain } = env;
  if (!/^[A-Z0-9]{10}$/.test(team ?? '') || !profile?.trim()) throw new Error('APPLE_TEAM_ID and APPLE_KEYCHAIN_PROFILE are required');
  if (lstatSync(join(feed, zipName), { throwIfNoEntry: false })) throw new Error('Feed ZIP already exists: ' + zipName);
  const credentials = ['--keychain-profile', profile, ...(keychain ? ['--keychain', keychain] : [])];
  const native = (cmd, args, options) => run(cmd, args, { ...options, env });
  const { expectedAppId } = readMacExpectations();
  const expected = { expectedAppId, expectedTeam: team, expectedArch: 'arm64',
    expectedVersion: version, expectedBuildVersion: version };
  const signature = { ...expected, assessment: 'signature' };
  const cdHash = verifyApp(app, signature, native);

  mkdirSync(work);
  const submissionZip = join(work, 'submission.zip');
  makeZip(app, submissionZip, native);
  const sha256 = await digest(submissionZip, 'sha256', 'hex');
  writeFileSync(join(work, 'submission.sha256'), sha256 + '  submission.zip\n');
  const receipt = requestNotarization({ appPath: app, submissionZip, sha256, cdHash }, work, credentials, native);

  requireSameApp(verifyApp(app, signature, native), cdHash, 'App before stapling');
  for (const action of ['staple', 'validate']) {
    requireSuccess('stapler ' + action, probe(XCRUN, ['stapler', action, app], native, { timeout: 5 * MINUTE }));
  }
  requireSameApp(verifyApp(app, { ...expected, assessment: 'distribution', requireStapled: false }, native), cdHash, 'Stapled app');

  const zipPath = join(work, zipName);
  const size = makeZip(app, zipPath, native);
  verifyExport(zipPath, work, expected, cdHash, native);
  const sha512 = await digest(zipPath, 'sha512', 'base64');
  publishFeed(feed, zipName, zipPath, feedManifest({ version, zipName, size, sha512, releaseDate: new Date().toISOString() }));
  return { receipt, zipPath: join(feed, zipName), manifestPath: join(feed, 'latest-mac.yml') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [appPath, feedDir, version, workDir] = process.argv.slice(2);
  try {
    if (process.argv.length !== 6) throw new Error('usage: run-developer-release.mjs <app path> <feed dir> <stamped version> <new work dir>');
    const result = await runDeveloperRelease({ appPath, feedDir, version, workDir });
    console.log('notarization accepted: ' + result.receipt.id);
    console.log('feed: ' + result.manifestPath + ' -> ' + basename(result.zipPath));
  } catch (error) {
    console.error('[developer-release] ' + error.message);
    if (workDir) console.error('[developer-release] work directory: ' + resolve(workDir));
    process.exitCode = 1;
  }
}
