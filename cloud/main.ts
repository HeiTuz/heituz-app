import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { fileDownload } from '../lib/fal/directPort.js';
import { FalError, type FalQueuePort } from '../lib/fal/types.js';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.js';
import { createCloudStore } from './store.js';
import { createCloudAuth } from './auth.js';
import type { RevokeIdentityHook } from './accountDeletion.js';
import { appleOidcConfig, googleOidcConfig, parseAudienceList } from './oidc.js';
import { createWallet } from './wallet.js';
import { createDailyFree, DEFAULT_DAILY_FREE_CREDITS, type DailyFreeConfig } from './dailyFree.js';
import { CloudQuotes, falCloudPricing, type CloudPricing } from './quotes.js';
import { CloudJobs } from './jobs.js';
import { CloudWorker, type CloudWorkerOptions } from './worker.js';
import {
  createFailClosedModerationPort, DEFAULT_MODERATION_SCENE, kieModerationPort,
  type ModerationPort,
} from './moderation.js';
import { applyResultPostProcess } from './watermark.js';
import { createEnrollmentService, type StylePromptResolver } from './enrollment.js';
import { createFileStyleResolver, createUrlStyleResolver } from './presetCatalog.js';
import { createCloudApp, cloudAppOptionsFromEnv } from './app.js';
import { mountCloudJobs } from './routes.js';
import { createCloudSweeper } from './sweeper.js';
import { createBackupScheduler, type BackupScheduler } from './backup.js';
import { mountCloudConsent } from './consent.js';
import { CloudError } from './errors.js';
import { mountCloudOta } from './otaRoutes.js';
import { mountCloudReports } from './reports.js';
import { createMobileIapService, type MobileIapService } from './billing/mobileIap.js';
import { mountMobileIapRoutes, type StoreNotificationHandlers } from './billing/mobileIapRoutes.js';
import { createAppleStoreVerifier } from './billing/appleVerifier.js';
import { createCompositeStoreVerifier } from './billing/compositeVerifier.js';
import { createPlayStoreVerifier, playServiceAccountSchema } from './billing/playVerifier.js';
import { createUnconfiguredStoreVerifier, type StoreReceiptVerifier } from './billing/storeVerifier.js';
import { createAppleAppAttestVerifier } from './attestation/appleAppAttest.js';
import { createPlayIntegrityVerifier } from './attestation/playIntegrity.js';
import {
  createCompositeDeviceVerifier,
  createUnconfiguredDeviceVerifier,
  type DeviceAttestationVerifier,
} from './attestation/types.js';
import { createDeviceAttestationService, mountDeviceAttestationRoutes } from './deviceAttestation.js';
import { mountAdminRoutes } from './admin.js';
import { mountLegalRoutes } from './legal.js';
import { mountMemberRoutes, parseAdminEmailSet } from './members.js';
import { mountPresetMetricsRoutes } from './presetMetrics.js';
import { resolveBestRanking } from '../lib/presetFeed/curation.js';
import { PRESET_BEST_RANKINGS } from '../shared/preset/feedTypes.js';
import { mountCloudSegments } from './segments.js';
import { kieSegmentPort } from './segmentPort.js';
import { KIE_FILE_HOST, kieImagePort } from '../lib/cloud/kieImagePort.js';
import { creditSupplierPort } from '../lib/cloud/creditSupplier.js';
import type { SegmentPort } from '../shared/cloud/segments.js';

const positiveMs = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const envSchema = z.object({
  IMGGEN2_CLOUD_DB_PATH: z.string().trim().min(1),
  IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: z.string().trim().min(1),
  IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS: z.string().optional(),
  IMGGEN2_CLOUD_APPLE_CLIENT_IDS: z.string().optional(),
  IMGGEN2_CLOUD_REDIRECT_ALLOWLIST: z.string().optional(),
  IMGGEN2_CLOUD_HOST: z.string().default('127.0.0.1'),
  IMGGEN2_CLOUD_PORT: z.coerce.number().int().min(0).max(65535).default(47334),
  IMGGEN2_CLOUD_SESSION_TTL_MS: positiveMs.default(86400_000),
  IMGGEN2_CLOUD_MOBILE_SESSION_TTL_MS: positiveMs.default(30 * 86400_000),
  IMGGEN2_CLOUD_COMPENSATION_TTL_MS: positiveMs.default(30 * 86400_000),
  IMGGEN2_CLOUD_QUOTE_TTL_MS: positiveMs.default(60_000),
  IMGGEN2_CLOUD_SWEEP_INTERVAL_MS: positiveMs.max(2_147_483_647).default(15_000),
  IMGGEN2_CLOUD_FAL_LIFECYCLE_SECONDS: z.coerce.number().int().positive().default(86400),
  IMGGEN2_CLOUD_PRICING_POLICY_JSON: z.string().optional(),
  IMGGEN2_CLOUD_PRICING_POLICY_PATH: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_GOOGLE_CLIENT_SECRET: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_REQUIRE_CONSENT: z.enum(['0', '1']).default('0'),
  IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  IMGGEN2_CLOUD_FIRST_GRANT_DAYS: z.coerce.number().int().positive().max(36500).default(60),
  IMGGEN2_CLOUD_CREDIT_BETA_ACCOUNTS: z.string().optional(),
  IMGGEN2_CLOUD_KIE_KEY: z.string().trim().optional(),
  IMGGEN2_CLOUD_CREDIT_SUPPLIER: z.enum(['fal', 'kie-first']).default('fal'),
  IMGGEN2_CLOUD_SEGMENT_HOURLY_LIMIT: z.coerce.number().int().positive().default(30),
  IMGGEN2_CLOUD_DAILY_FREE_CREDITS: z.coerce.number().int().positive().max(1_000_000_000).default(DEFAULT_DAILY_FREE_CREDITS),
  IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT: z.preprocess(
    value => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  ),
  IMGGEN2_CLOUD_BACKUP_DIR: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_BACKUP_INTERVAL_MS: positiveMs.max(2_147_483_647).default(3_600_000),
  IMGGEN2_CLOUD_BACKUP_RETAIN: z.coerce.number().int().positive().default(24),
  IMGGEN2_CLOUD_MODERATION_ENABLED: z.enum(['0', '1']).default('0'),
  IMGGEN2_CLOUD_MODERATION_SCENE: z.string().trim().min(1).default(DEFAULT_MODERATION_SCENE),
  IMGGEN2_CLOUD_PRESET_FEED_PATH: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_PRESET_FEED_URL: z.string().trim().url().optional(),
  IMGGEN2_CLOUD_OTA_DIR: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_STORE_IAP_ENABLED: z.enum(['0', '1']).default('0'),
  IMGGEN2_CLOUD_APPLE_BUNDLE_ID: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_PLAY_PACKAGE_NAME: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_PLAY_RTDN_TOKEN: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION: z.enum(['0', '1']).default('0'),
  IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_APPLE_TEAM_ID: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_APPLE_ATTEST_ALLOW_SANDBOX: z.enum(['0', '1']).default('0'),
  IMGGEN2_CLOUD_PLAY_INTEGRITY_PACKAGE_NAME: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: z.string().trim().min(1).optional(),
  IMGGEN2_CLOUD_ADMIN_TOKEN: z.string().trim().min(16).optional(),
  IMGGEN2_CLOUD_ADMIN_EMAILS: z.string().optional(),
  IMGGEN2_CLOUD_BEST_RANKING: z.enum(PRESET_BEST_RANKINGS).default('threads_views'),
  IMGGEN2_CLOUD_SUPPORT_EMAIL: z.string().trim().email().optional(),
});
type Overrides = { readonly falPort?: FalQueuePort; readonly segmentPort?: SegmentPort; readonly kieImagePort?: FalQueuePort; readonly moderation?: ModerationPort; readonly pricing?: CloudPricing; readonly resolveStylePrompt?: StylePromptResolver; readonly now?: () => number; readonly log?: (entry: { code: string; path: string }) => void; readonly onRevokeIdentity?: RevokeIdentityHook; readonly oidcFetch?: typeof fetch; readonly isActiveSubscriber?: CloudWorkerOptions['isActiveSubscriber']; readonly postProcessResult?: CloudWorkerOptions['postProcessResult']; readonly storeVerifier?: StoreReceiptVerifier; readonly deviceAttestationVerifier?: DeviceAttestationVerifier };
// download 는 키를 쓰지 않으니 fal 이 꺼져도 열어 둔다: 진행 중인 KIE 작업의 결과 파일을 받아 정산까지 가야 한다.
function unavailablePort(download: FalQueuePort['download']): FalQueuePort {
  const refuse = async (): Promise<never> => {
    throw new FalError('CLOUD_FAL_DISABLED', 'fal is retired; nothing is sent to fal', { outcome: 'failed' });
  };
  return { submit: refuse, status: refuse, result: refuse, cancel: refuse, download };
}
function pricingFromEnv(policy: string | undefined): CloudPricing {
  if (policy) return falCloudPricing(buildDevelopmentPolicy(JSON.parse(policy)));
  return { version: 'unconfigured', price() { throw new CloudError('CREDIT_POLICY_NOT_CONFIGURED', 503); } };
}
function dailyFreeFromConfig(config: z.infer<typeof envSchema>, now: () => number): DailyFreeConfig {
  return {
    dailyCredits: config.IMGGEN2_CLOUD_DAILY_FREE_CREDITS,
    globalDailyLimit: config.IMGGEN2_CLOUD_DAILY_FREE_GLOBAL_LIMIT ?? Infinity,
    requireDeviceAttestation: config.IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION === '1',
    now,
  };
}
function backupFromConfig(
  db: Database.Database,
  config: z.infer<typeof envSchema>,
  now: () => number,
  log: (entry: { code: string; path: string }) => void,
): BackupScheduler | undefined {
  if (!config.IMGGEN2_CLOUD_BACKUP_DIR) return undefined;
  return createBackupScheduler({
    db,
    destDir: config.IMGGEN2_CLOUD_BACKUP_DIR,
    retainCount: config.IMGGEN2_CLOUD_BACKUP_RETAIN,
    now: () => new Date(now()),
    onError: error => {
      const code = (error as { code?: unknown } | null)?.code;
      log({ code: typeof code === 'string' ? code : 'CLOUD_BACKUP_FAILED', path: '/backup' });
    },
  });
}
function authFromConfig(
  store: ReturnType<typeof createCloudStore>,
  config: z.infer<typeof envSchema>,
  now: () => number,
  adminEmails: ReadonlySet<string>,
  fetchImpl?: typeof fetch,
) {
  const extraGoogleIds = parseAudienceList(config.IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS);
  const appleIds = parseAudienceList(config.IMGGEN2_CLOUD_APPLE_CLIENT_IDS);
  const allowedRedirectPrefixes = parseAudienceList(config.IMGGEN2_CLOUD_REDIRECT_ALLOWLIST);
  const googleConfig = googleOidcConfig(
    config.IMGGEN2_CLOUD_GOOGLE_CLIENT_ID,
    config.IMGGEN2_CLOUD_SESSION_TTL_MS,
    config.IMGGEN2_CLOUD_GOOGLE_CLIENT_SECRET,
    { ...(extraGoogleIds.length ? { allowedAudiences: extraGoogleIds } : {}), ...(fetchImpl ? { fetchImpl } : {}) },
  );
  const appleConfig = appleIds.length
    ? appleOidcConfig(appleIds, config.IMGGEN2_CLOUD_SESSION_TTL_MS, fetchImpl ? { fetchImpl } : {})
    : undefined;
  return createCloudAuth(store, googleConfig, now, config.IMGGEN2_CLOUD_CREDIT_BETA_ACCOUNTS, {
    ...(appleConfig ? { appleConfig } : {}),
    ...(allowedRedirectPrefixes.length ? { allowedRedirectPrefixes } : {}),
    mobileSessionTtlMs: config.IMGGEN2_CLOUD_MOBILE_SESSION_TTL_MS,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(adminEmails.size ? { adminEmails } : {}),
  });
}

function moderationFromConfig(
  config: z.infer<typeof envSchema>,
  overrides: Overrides,
  now: () => number,
  log: (entry: { code: string; path: string }) => void,
): ModerationPort | undefined {
  if (overrides.moderation) return overrides.moderation;
  if (config.IMGGEN2_CLOUD_MODERATION_ENABLED !== '1') return undefined;
  if (config.IMGGEN2_CLOUD_KIE_KEY) {
    return kieModerationPort({ apiKey: config.IMGGEN2_CLOUD_KIE_KEY, scene: config.IMGGEN2_CLOUD_MODERATION_SCENE, now });
  }
  log({ code: 'CLOUD_MODERATION_WITHOUT_KEY', path: '/boot' });
  return createFailClosedModerationPort('KIE moderation key is not configured', config.IMGGEN2_CLOUD_MODERATION_SCENE, now);
}

function styleResolverFromConfig(
  config: z.infer<typeof envSchema>,
  overrides: Overrides,
  now: () => number,
  log: (entry: { code: string; path: string }) => void,
): StylePromptResolver | undefined {
  if (overrides.resolveStylePrompt) return overrides.resolveStylePrompt;
  const onError = () => log({ code: 'CLOUD_STYLE_CATALOG_RELOAD_FAILED', path: '/preset-feed' });
  if (config.IMGGEN2_CLOUD_PRESET_FEED_PATH) {
    return createFileStyleResolver(config.IMGGEN2_CLOUD_PRESET_FEED_PATH, onError);
  }
  if (config.IMGGEN2_CLOUD_PRESET_FEED_URL) {
    return createUrlStyleResolver(config.IMGGEN2_CLOUD_PRESET_FEED_URL, { now, onError });
  }
  return undefined;
}

function storeVerifiersFromConfig(config: z.infer<typeof envSchema>, now: () => number, overrides: Overrides) {
  const apple = config.IMGGEN2_CLOUD_APPLE_BUNDLE_ID && config.IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM
    ? createAppleStoreVerifier({ bundleId: config.IMGGEN2_CLOUD_APPLE_BUNDLE_ID, trustedRootCaPems: [config.IMGGEN2_CLOUD_APPLE_ROOT_CA_PEM], now })
    : undefined;
  const play = config.IMGGEN2_CLOUD_PLAY_PACKAGE_NAME && config.IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON
    ? createPlayStoreVerifier({ packageName: config.IMGGEN2_CLOUD_PLAY_PACKAGE_NAME, serviceAccount: playServiceAccountSchema.parse(JSON.parse(config.IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON)), now })
    : undefined;
  const verifier: StoreReceiptVerifier = overrides.storeVerifier
    ?? (apple || play ? createCompositeStoreVerifier({ ...(apple ? { apple } : {}), ...(play ? { play } : {}) }) : createUnconfiguredStoreVerifier());
  const notifications: StoreNotificationHandlers = {
    ...(apple ? { apple } : {}),
    ...(play ? { play } : {}),
    ...(config.IMGGEN2_CLOUD_PLAY_RTDN_TOKEN ? { playRtdnToken: config.IMGGEN2_CLOUD_PLAY_RTDN_TOKEN } : {}),
  };
  return { verifier, notifications, configured: Boolean(overrides.storeVerifier || apple || play) };
}

function deviceAttestationFromConfig(
  store: ReturnType<typeof createCloudStore>,
  config: z.infer<typeof envSchema>,
  now: () => number,
  overrides: Overrides,
) {
  const ios = config.IMGGEN2_CLOUD_APPLE_TEAM_ID && config.IMGGEN2_CLOUD_APPLE_BUNDLE_ID && config.IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM
    ? createAppleAppAttestVerifier({
        teamId: config.IMGGEN2_CLOUD_APPLE_TEAM_ID,
        bundleId: config.IMGGEN2_CLOUD_APPLE_BUNDLE_ID,
        trustedRootCaPems: [config.IMGGEN2_CLOUD_APPLE_ATTEST_ROOT_CA_PEM],
        allowSandbox: config.IMGGEN2_CLOUD_APPLE_ATTEST_ALLOW_SANDBOX === '1',
        now,
      })
    : undefined;
  const playSaJson = config.IMGGEN2_CLOUD_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON ?? config.IMGGEN2_CLOUD_PLAY_SERVICE_ACCOUNT_JSON;
  const playPkg = config.IMGGEN2_CLOUD_PLAY_INTEGRITY_PACKAGE_NAME ?? config.IMGGEN2_CLOUD_PLAY_PACKAGE_NAME;
  const android = playPkg && playSaJson
    ? createPlayIntegrityVerifier({ packageName: playPkg, serviceAccount: playServiceAccountSchema.parse(JSON.parse(playSaJson)), now })
    : undefined;
  const verifier = overrides.deviceAttestationVerifier
    ?? (ios || android ? createCompositeDeviceVerifier({ ...(ios ? { ios } : {}), ...(android ? { android } : {}) }) : createUnconfiguredDeviceVerifier());
  return createDeviceAttestationService({ store, verifier, pepper: config.IMGGEN2_CLOUD_DEVICE_ATTEST_PEPPER, now });
}

/** 베타 전용 조립이다. 결제 서비스와 결제 라우트는 생성하지 않는다. */
export function assembleCloud(env: NodeJS.ProcessEnv, overrides: Overrides = {}) {
  const config = envSchema.parse(env), appOptions = cloudAppOptionsFromEnv(env), now = overrides.now ?? Date.now;
  // fal is retired (2026-11-24): the server builds no fal transport; only a test's injected falPort stands in. A stale IMGGEN2_CLOUD_FAL_* env is ignored.
  const falOpen = overrides.falPort !== undefined;
  const fal = overrides.falPort ?? unavailablePort(fileDownload({ fileHost: KIE_FILE_HOST }));
  const kie = config.IMGGEN2_CLOUD_KIE_KEY ? overrides.kieImagePort ?? kieImagePort({ apiKey: config.IMGGEN2_CLOUD_KIE_KEY, fetch, download: fileDownload({ fileHost: KIE_FILE_HOST }) }) : undefined;
  const kieOpen = Boolean(kie) && config.IMGGEN2_CLOUD_CREDIT_SUPPLIER === 'kie-first';
  const log = overrides.log ?? (entry => console.error(JSON.stringify(entry)));
  // A KIE key keeps an open KIE ref inspectable even when new submits are closed; a request outside the KIE table goes to the closed fal port and is refused.
  const port = falOpen || kie ? creditSupplierPort({ fal, kie }, config.IMGGEN2_CLOUD_CREDIT_SUPPLIER) : fal;
  if (config.IMGGEN2_CLOUD_CREDIT_SUPPLIER === 'kie-first' && !config.IMGGEN2_CLOUD_KIE_KEY) log({ code: 'CLOUD_KIE_FIRST_WITHOUT_KEY', path: '/boot' });
  const moderation = moderationFromConfig(config, overrides, now, log);
  const pricing = overrides.pricing ?? pricingFromEnv(config.IMGGEN2_CLOUD_PRICING_POLICY_JSON
    ?? (config.IMGGEN2_CLOUD_PRICING_POLICY_PATH ? readFileSync(config.IMGGEN2_CLOUD_PRICING_POLICY_PATH, 'utf8') : undefined));
  const db = new Database(config.IMGGEN2_CLOUD_DB_PATH);
  try {
    const adminEmails = parseAdminEmailSet(config.IMGGEN2_CLOUD_ADMIN_EMAILS);
    const store = createCloudStore(db), auth = authFromConfig(store, config, now, adminEmails, overrides.oidcFetch);
    const wallet = createWallet(store, { compensationTtlMs: config.IMGGEN2_CLOUD_COMPENSATION_TTL_MS, now });
    const dailyFreeConfig = dailyFreeFromConfig(config, now), dailyFree = createDailyFree(store, wallet, dailyFreeConfig);
    const resolveStylePrompt = styleResolverFromConfig(config, overrides, now, log);
    const enrollment = createEnrollmentService({ store, moderation, now,
      ...(resolveStylePrompt ? { resolveStylePrompt } : {}) });
    const quotes = new CloudQuotes(store, wallet, pricing, now, config.IMGGEN2_CLOUD_QUOTE_TTL_MS, enrollment);
    const jobs = new CloudJobs(store, wallet, quotes, port, now, config.IMGGEN2_CLOUD_FAL_LIFECYCLE_SECONDS, { moderation, enrollment });
    jobs.recover();
    const storeSetup = storeVerifiersFromConfig(config, now, overrides);
    const deviceAttestation = deviceAttestationFromConfig(store, config, now, overrides);
    const iapEnabled = storeSetup.configured || config.IMGGEN2_CLOUD_STORE_IAP_ENABLED === '1';
    const mobileIap: MobileIapService | undefined = iapEnabled
      ? createMobileIapService({
          store,
          wallet,
          verifier: storeSetup.verifier,
          now,
          ...(overrides.isActiveSubscriber ? { isActiveWebSubscriber: overrides.isActiveSubscriber } : {}),
        })
      : undefined;
    const isActiveSubscriber: CloudWorkerOptions['isActiveSubscriber'] = overrides.isActiveSubscriber && mobileIap
      ? accountId => Boolean(overrides.isActiveSubscriber?.(accountId) || mobileIap.activeSubscription(accountId))
      : overrides.isActiveSubscriber ?? (mobileIap ? accountId => Boolean(mobileIap.activeSubscription(accountId)) : undefined);
    const worker = new CloudWorker(jobs, undefined, {
      isActiveSubscriber, moderation, dailyFree: dailyFreeConfig,
      postProcessResult: overrides.postProcessResult ?? (input =>
        applyResultPostProcess(input.bytes, input.contentType, { watermark: input.watermark })),
    });
    const sweeper = createCloudSweeper(store, worker, log, () => { enrollment.sweepExpiredSheetBytes(now()); });
    const backup = backupFromConfig(db, config, now, log);
    const app = createCloudApp(auth, app => {
      mountCloudConsent(app, auth, store, now, config.IMGGEN2_CLOUD_REQUIRE_CONSENT === '1',
        { wallet, credits: config.IMGGEN2_CLOUD_FIRST_GRANT_CREDITS, days: config.IMGGEN2_CLOUD_FIRST_GRANT_DAYS });
      if (!falOpen && !kieOpen) app.post('/v1/jobs', () => { throw new CloudError('CLOUD_FAL_DISABLED', 503); });
      mountCloudJobs(app, auth, jobs, worker, config.IMGGEN2_CLOUD_REQUIRE_CONSENT === '1', dailyFreeConfig, isActiveSubscriber);
      mountDeviceAttestationRoutes(app, auth, deviceAttestation);
      mountMemberRoutes(app, auth, store, wallet, { adminEmails, now });
      mountAdminRoutes(app, { auth, store, wallet, mobileIap, adminToken: config.IMGGEN2_CLOUD_ADMIN_TOKEN, now });
      mountLegalRoutes(app, { store, now, supportEmail: config.IMGGEN2_CLOUD_SUPPORT_EMAIL });
      mountPresetMetricsRoutes(app, auth, store, { bestRanking: resolveBestRanking(config.IMGGEN2_CLOUD_BEST_RANKING), now });
      mountCloudReports(app, auth, store, now);
      if (mobileIap) mountMobileIapRoutes(app, auth, wallet, mobileIap, storeSetup.notifications);
      mountCloudSegments(app, auth, store, { now, hourlyLimit: config.IMGGEN2_CLOUD_SEGMENT_HOURLY_LIMIT,
        port: config.IMGGEN2_CLOUD_KIE_KEY ? overrides.segmentPort ?? kieSegmentPort(config.IMGGEN2_CLOUD_KIE_KEY) : undefined });
      if (config.IMGGEN2_CLOUD_OTA_DIR) mountCloudOta(app, config.IMGGEN2_CLOUD_OTA_DIR);
    }, { ...appOptions, now, ready: () => store.ready(), ...(overrides.log ? { log } : {}), ...(overrides.onRevokeIdentity ? { onRevokeIdentity: overrides.onRevokeIdentity } : {}) });
    return { config, db, store, auth, wallet, dailyFree, deviceAttestation, enrollment, quotes, jobs, worker, sweeper, backup, moderation, mobileIap, app };
  } catch (error) {
    db.close();
    throw error;
  }
}
export async function startCloud(env: NodeJS.ProcessEnv = process.env, overrides: Overrides = {}) {
  const runtime = assembleCloud(env, overrides), server = createServer(runtime.app);
  try {
    const listening = once(server, 'listening');
    server.listen(runtime.config.IMGGEN2_CLOUD_PORT, runtime.config.IMGGEN2_CLOUD_HOST);
    await listening;
  } catch (error) {
    runtime.db.close();
    throw error;
  }
  const timer = setInterval(() => { void runtime.sweeper.run(); }, runtime.config.IMGGEN2_CLOUD_SWEEP_INTERVAL_MS);
  timer.unref();
  const backupTimer = runtime.backup
    ? setInterval(() => { void runtime.backup?.run(); }, runtime.config.IMGGEN2_CLOUD_BACKUP_INTERVAL_MS)
    : undefined;
  backupTimer?.unref();
  return { ...runtime, server, async close() {
    clearInterval(timer);
    if (backupTimer) clearInterval(backupTimer);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await runtime.sweeper.drain();
    await runtime.backup?.drain();
    runtime.db.close();
  } };
}
export type CloudRuntime = Awaited<ReturnType<typeof startCloud>>;
async function main() {
  const runtime = await startCloud();
  const shutdown = () => { void runtime.close().catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => { console.error(JSON.stringify({ code: 'CLOUD_START_FAILED', path: '/boot' })); process.exitCode = 1; });
}
