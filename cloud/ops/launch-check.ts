import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { STORE_CATALOG } from '../../shared/cloud/storeCatalog.js';
import { playServiceAccountSchema } from '../billing/playVerifier.js';
import {
  OpsUsageError, isMain, parseFlags, processIo, reportFailure, type OpsIo,
} from './common.js';

export type LaunchCheckStatus = 'pass' | 'warn' | 'fail';
export type LaunchCheckCategory = 'core' | 'auth' | 'iap' | 'attestation' | 'safety_ops' | 'live';

export interface LaunchCheckItem {
  readonly id: string;
  readonly category: LaunchCheckCategory;
  readonly status: LaunchCheckStatus;
  readonly message: string;
}

export interface LaunchCheckReport {
  readonly ready: boolean;
  readonly counts: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly checks: readonly LaunchCheckItem[];
}

const emailSchema = z.string().trim().email();

function trimmed(env: Readonly<Record<string, string | undefined>>, key: string): string {
  return (env[key] ?? '').trim();
}

function hasPemCertificate(raw: string): boolean {
  return raw.includes('-----BEGIN CERTIFICATE-----') && raw.includes('-----END CERTIFICATE-----');
}

function isValidPlayServiceAccount(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return playServiceAccountSchema.safeParse(parsed).success;
  } catch {
    return false;
  }
}

function isValidNonNegativeInt(raw: string): boolean {
  if (!raw) return false;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0;
}

function item(
  id: string,
  category: LaunchCheckCategory,
  status: LaunchCheckStatus,
  message: string,
): LaunchCheckItem {
  return { id, category, status, message };
}

export function parseEnvFile(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trimStart() : line;
    const eqIdx = stripped.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = stripped.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = stripped.slice(eqIdx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      const inner = value.slice(1, -1);
      value = inner.trimStart().startsWith('{') ? inner : inner.replace(/\\n/g, '\n');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function summarizeChecks(checks: readonly LaunchCheckItem[]): LaunchCheckReport {
  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const check of checks) {
    if (check.status === 'pass') pass += 1;
    else if (check.status === 'warn') warn += 1;
    else fail += 1;
  }
  return { ready: fail === 0, counts: { pass, warn, fail }, checks };
}

export function evaluateLaunchEnv(env: Readonly<Record<string, string | undefined>>): LaunchCheckReport {
  const checks: LaunchCheckItem[] = [];

  // Core
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_DB_PATH')
    ? item('core.db_path', 'core', 'pass', 'IMGGEN2_CLOUD_DB_PATH is set')
    : item('core.db_path', 'core', 'fail', 'IMGGEN2_CLOUD_DB_PATH is missing'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_TRUST_PROXY') === '1'
    ? item('core.trust_proxy', 'core', 'pass', 'IMGGEN2_CLOUD_TRUST_PROXY=1')
    : item('core.trust_proxy', 'core', 'fail', 'IMGGEN2_CLOUD_TRUST_PROXY must be 1 behind Caddy'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_CREDIT_SUPPLIER') === 'kie-first'
    ? item('core.supplier', 'core', 'pass', 'IMGGEN2_CLOUD_CREDIT_SUPPLIER=kie-first')
    : item('core.supplier', 'core', 'fail', 'IMGGEN2_CLOUD_CREDIT_SUPPLIER must be kie-first for production'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_KIE_KEY')
    ? item('core.kie_key', 'core', 'pass', 'IMGGEN2_CLOUD_KIE_KEY is set')
    : item('core.kie_key', 'core', 'fail', 'IMGGEN2_CLOUD_KIE_KEY is missing'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_REQUIRE_CONSENT') === '1'
    ? item('core.require_consent', 'core', 'pass', 'IMGGEN2_CLOUD_REQUIRE_CONSENT=1')
    : item('core.require_consent', 'core', 'fail', 'IMGGEN2_CLOUD_REQUIRE_CONSENT must be 1'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_FAL_ENABLED') || trimmed(env, 'IMGGEN2_CLOUD_FAL_KEY')
    ? item('core.retired_fal', 'core', 'warn', 'Retired IMGGEN2_CLOUD_FAL_* keys are still present and can be removed')
    : item('core.retired_fal', 'core', 'pass', 'No retired IMGGEN2_CLOUD_FAL_* keys present'));

  // Auth
  const googleClientId = trimmed(env, 'IMGGEN2_CLOUD_GOOGLE_CLIENT_ID');
  checks.push(googleClientId && googleClientId !== 'not-configured'
    ? item('auth.google_web', 'auth', 'pass', 'IMGGEN2_CLOUD_GOOGLE_CLIENT_ID is configured')
    : item('auth.google_web', 'auth', 'fail', 'IMGGEN2_CLOUD_GOOGLE_CLIENT_ID is missing or not-configured'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS')
    ? item('auth.google_mobile', 'auth', 'pass', 'IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS is set')
    : item('auth.google_mobile', 'auth', 'warn', 'IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS is not set'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_APPLE_CLIENT_IDS')
    ? item('auth.apple', 'auth', 'pass', 'IMGGEN2_CLOUD_APPLE_CLIENT_IDS is set')
    : item('auth.apple', 'auth', 'fail', 'IMGGEN2_CLOUD_APPLE_CLIENT_IDS is required for Sign in with Apple (Guideline 4.8)'));

  // Store IAP
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_STORE_IAP_ENABLED') === '1'
    ? item('iap.enabled', 'iap', 'pass', 'IMGGEN2_CLOUD_STORE_IAP_ENABLED=1')
    : item('iap.enabled', 'iap', 'fail', 'IMGGEN2_CLOUD_STORE_IAP_ENABLED must be 1'));
  const appleBundleId = trimmed(env, 'IMGGEN2_CLOUD_APPLE_BUNDLE_ID');
  const appleRootCa = trimmed(env, 'IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM');
  checks.push(appleBundleId && hasPemCertificate(appleRootCa)
    ? item('iap.apple', 'iap', 'pass', 'Apple StoreKit verifier bundle ID and Root CA PEM are configured')
    : item('iap.apple', 'iap', 'fail', 'IMGGEN2_CLOUD_APPLE_BUNDLE_ID or IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM is missing/invalid'));

  const playPkg = trimmed(env, 'IMGGEN2_CLOUD_PLAY_PACKAGE_NAME');
  const playSa = trimmed(env, 'IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON');
  checks.push(playPkg && isValidPlayServiceAccount(playSa)
    ? item('iap.play', 'iap', 'pass', 'Google Play verifier package name and service account JSON are valid')
    : item('iap.play', 'iap', 'fail', 'IMGGEN2_CLOUD_PLAY_PACKAGE_NAME or IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON is missing/invalid'));

  checks.push(trimmed(env, 'IMGGEN2_CLOUD_PLAY_RTDN_TOKEN').length >= 16
    ? item('iap.play_rtdn_token', 'iap', 'pass', 'IMGGEN2_CLOUD_PLAY_RTDN_TOKEN is set (>=16 chars)')
    : item('iap.play_rtdn_token', 'iap', 'fail', 'IMGGEN2_CLOUD_PLAY_RTDN_TOKEN must be at least 16 chars'));

  // Device Attestation
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION') === '1'
    ? item('attest.required', 'attestation', 'pass', 'IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION=1')
    : item('attest.required', 'attestation', 'fail', 'IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION must be 1'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER').length >= 16
    ? item('attest.pepper', 'attestation', 'pass', 'IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER is set (>=16 chars)')
    : item('attest.pepper', 'attestation', 'fail', 'IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER must be at least 16 chars'));

  const appleTeamId = trimmed(env, 'IMGGEN2_CLOUD_APPLE_TEAM_ID');
  const appleAttestCa = trimmed(env, 'IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM');
  checks.push(appleTeamId && appleBundleId && hasPemCertificate(appleAttestCa)
    ? item('attest.apple', 'attestation', 'pass', 'Apple App Attest team ID, bundle ID, and Root CA PEM are valid')
    : item('attest.apple', 'attestation', 'fail', 'IMGGEN2_CLOUD_APPLE_TEAM_ID, IMGGEN2_CLOUD_APPLE_BUNDLE_ID, or IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM is missing/invalid'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_APPLE_ATTEST_ALLOW_SANDBOX') === '1'
    ? item('attest.apple_sandbox', 'attestation', 'warn', 'IMGGEN2_CLOUD_APPLE_ATTEST_ALLOW_SANDBOX=1 is enabled (disable after sandbox testing)')
    : item('attest.apple_sandbox', 'attestation', 'pass', 'Apple App Attest sandbox mode is disabled'));

  const integrityPkg = trimmed(env, 'IMGGEN2_CLOUD_PLAY_INTEGRITY_PACKAGE_NAME') || playPkg;
  const integritySa = trimmed(env, 'IMGGEN2_CLOUD_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON') || playSa;
  checks.push(integrityPkg && isValidPlayServiceAccount(integritySa)
    ? item('attest.play', 'attestation', 'pass', 'Play Integrity package name and service account JSON are valid')
    : item('attest.play', 'attestation', 'fail', 'Play Integrity package name or service account JSON is missing/invalid'));

  // Safety & Ops
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_MODERATION_ENABLED') === '1'
    ? item('ops.moderation', 'safety_ops', 'pass', 'IMGGEN2_CLOUD_MODERATION_ENABLED=1')
    : item('ops.moderation', 'safety_ops', 'fail', 'IMGGEN2_CLOUD_MODERATION_ENABLED must be 1'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_ADMIN_TOKEN').length >= 16
    ? item('ops.admin_token', 'safety_ops', 'pass', 'IMGGEN2_CLOUD_ADMIN_TOKEN is set (>=16 chars)')
    : item('ops.admin_token', 'safety_ops', 'fail', 'IMGGEN2_CLOUD_ADMIN_TOKEN must be at least 16 chars'));
  checks.push(trimmed(env, 'IMGGEN2_CLOUD_ADMIN_EMAILS')
    ? item('ops.admin_emails', 'safety_ops', 'pass', 'IMGGEN2_CLOUD_ADMIN_EMAILS is set')
    : item('ops.admin_emails', 'safety_ops', 'warn', 'IMGGEN2_CLOUD_ADMIN_EMAILS is not set'));
  checks.push(isValidNonNegativeInt(trimmed(env, 'IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT'))
    ? item('ops.daily_free_limit', 'safety_ops', 'pass', 'IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT is configured')
    : item('ops.daily_free_limit', 'safety_ops', 'warn', 'IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT is not set (defaults to unlimited)'));
  checks.push(emailSchema.safeParse(trimmed(env, 'IMGGEN2_CLOUD_SUPPORT_EMAIL')).success
    ? item('ops.support_email', 'safety_ops', 'pass', 'IMGGEN2_CLOUD_SUPPORT_EMAIL is valid')
    : item('ops.support_email', 'safety_ops', 'fail', 'IMGGEN2_CLOUD_SUPPORT_EMAIL is missing or invalid email'));

  return summarizeChecks(checks);
}

async function probeStoreCatalog(origin: string, fetchImpl: typeof fetch): Promise<LaunchCheckItem> {
  try {
    const res = await fetchImpl(`${origin}/v1/store/catalog`);
    if (res.status !== 200) {
      return item('live.store_catalog', 'live', 'fail', `GET /v1/store/catalog returned HTTP ${res.status}`);
    }
    const body = await res.json() as { products?: Array<{ id?: unknown }> };
    const returnedIds = new Set((body.products ?? []).map(p => p.id));
    const missing = STORE_CATALOG.map(p => p.id).filter(id => !returnedIds.has(id));
    if (missing.length > 0) {
      return item('live.store_catalog', 'live', 'fail', `GET /v1/store/catalog missing SKUs: ${missing.join(', ')}`);
    }
    return item('live.store_catalog', 'live', 'pass', `GET /v1/store/catalog returned all ${STORE_CATALOG.length} SKUs`);
  } catch (error) {
    return item('live.store_catalog', 'live', 'fail', `GET /v1/store/catalog failed: ${(error as Error).message}`);
  }
}

async function probeStatusRoute(
  id: string,
  origin: string,
  path: string,
  fetchImpl: typeof fetch,
  verifyReady = false,
): Promise<LaunchCheckItem> {
  try {
    const res = await fetchImpl(`${origin}${path}`);
    if (res.status !== 200) {
      return item(id, 'live', 'fail', `GET ${path} returned HTTP ${res.status}`);
    }
    if (verifyReady) {
      const json = await res.json() as { ready?: unknown };
      if (json.ready !== true) {
        return item(id, 'live', 'fail', `GET ${path} returned ready=${String(json.ready)}`);
      }
    }
    return item(id, 'live', 'pass', `GET ${path} returned HTTP 200`);
  } catch (error) {
    return item(id, 'live', 'fail', `GET ${path} failed: ${(error as Error).message}`);
  }
}

export async function probeLiveCloud(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<LaunchCheckItem[]> {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return [item('live.domain', 'live', 'fail', `Invalid --base-url: ${baseUrl}`)];
  }
  const checks: LaunchCheckItem[] = [];
  if (parsed.protocol !== 'https:') {
    checks.push(item('live.domain', 'live', 'fail', `Production base URL must use https: (${parsed.origin})`));
  } else if (parsed.hostname.endsWith('.sslip.io')) {
    checks.push(item('live.domain', 'live', 'fail', `Custom domain required for store launch (currently ${parsed.hostname})`));
  } else {
    checks.push(item('live.domain', 'live', 'pass', `Custom HTTPS domain active (${parsed.origin})`));
  }
  const origin = parsed.origin;
  checks.push(await probeStatusRoute('live.ready', origin, '/ready', fetchImpl, true));
  checks.push(await probeStoreCatalog(origin, fetchImpl));
  checks.push(await probeStatusRoute('live.legal_privacy', origin, '/legal/privacy', fetchImpl));
  checks.push(await probeStatusRoute('live.legal_terms', origin, '/legal/terms', fetchImpl));
  checks.push(await probeStatusRoute('live.legal_account_deletion', origin, '/legal/account-deletion', fetchImpl));
  checks.push(await probeStatusRoute('live.legal_support', origin, '/legal/support', fetchImpl));
  return checks;
}

function formatTextReport(report: LaunchCheckReport): string[] {
  const lines = report.checks.map(check => `[${check.status.toUpperCase()}] (${check.category}) ${check.id}: ${check.message}`);
  lines.push(
    `SUMMARY: ready=${report.ready} pass=${report.counts.pass} warn=${report.counts.warn} fail=${report.counts.fail}`,
  );
  return lines;
}

export async function runLaunchCheck(
  argv: readonly string[],
  deps: { readonly env?: NodeJS.ProcessEnv; readonly io?: OpsIo; readonly fetchImpl?: typeof fetch } = {},
): Promise<number> {
  const io = deps.io ?? processIo;
  const flags = parseFlags(argv);
  const format = flags.get('format') ?? 'text';
  if (format !== 'text' && format !== 'json') {
    throw new OpsUsageError('--format 은 text 또는 json 이어야 한다');
  }
  const envFile = flags.get('env-file');
  const mergedEnv: Record<string, string | undefined> = envFile
    ? { ...(deps.env ?? {}), ...parseEnvFile(readFileSync(envFile, 'utf8')) }
    : { ...(deps.env ?? process.env) };

  const envReport = evaluateLaunchEnv(mergedEnv);
  const baseUrl = flags.get('base-url')?.trim();
  const liveChecks = baseUrl ? await probeLiveCloud(baseUrl, deps.fetchImpl ?? fetch) : [];
  const report = summarizeChecks([...envReport.checks, ...liveChecks]);

  if (format === 'json') {
    io.out(JSON.stringify(report, null, 2));
  } else {
    for (const line of formatTextReport(report)) io.out(line);
  }
  return report.counts.fail === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  void runLaunchCheck(process.argv.slice(2))
    .then(code => { process.exitCode = code; })
    .catch(error => { process.exitCode = reportFailure(error, processIo); });
}
