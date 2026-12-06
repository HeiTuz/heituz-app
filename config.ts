import { previewConfigEnvironment } from "./lib/offlinePreview.js";
// config.js — centralized runtime configuration (0.09.12).
//
// Single source of truth for ports, limits, paths, and tunables. All server,
// lib, and script code should import `config` (or named legacy constants) from
// here rather than reading `process.env` directly.
//
// Priority: env var > ${IMGGEN2_CONFIG_DIR}/config.json > built-in default.
// `config.json` is loaded once at module import. Mutating the file at runtime
// requires a server restart (same as env vars).
//
// Import only pure policy helpers from lib/*; never runtime owners that import config.

import { defaultLibraryDir, resolveConfigDir } from "./lib/appPaths.js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import { parsePublicOrigins } from "./lib/localAccessPolicy.js";
export { SSE_STREAM_POLICY } from "./lib/eventsPolicy.js";
import { deriveSupportedImageModels, deriveUnsupportedImageModels } from "./lib/providers/derive.js";
import { migrateOAuthImageModel } from "./lib/oauthLegacyModels.js";
import { FALLBACK_IMAGE_MODEL } from "./lib/imageModels.js";
import { readImageLaneConfig } from "./lib/imageLaneConfig.js";
import { mpwAutoUpdateDefault, resolveMpwAutoUpdateSetting } from "./lib/mpw/auto-update-setting.js";
import { readDistribution } from "./lib/productBoundary.js";
import {
  DEFAULT_PROMPT_BUILDER_MODELS,
  PROMPT_BUILDER_BACKENDS,
  PROMPT_BUILDER_MODELS,
  type PromptBuilderBackend,
} from "./lib/promptBuilder/constants.js";

// 4.6 rewrites prompts in ways that read worse than 4.3 for this planner's job, which
// is judged by the result rather than a benchmark. 4.6 stays selectable below.
export const DEFAULT_GROK_PLANNER_MODEL = "grok-4.3";
export const AGY_PROCESS_POLICY = Object.freeze({ timeoutMs: 360_000, terminateGraceMs: 1000, maxOutputBytes: 1_048_576 });
export const AGY_ARTIFACT_POLICY = Object.freeze({ maxBytes: 52_428_800, chunkBytes: 65_536 });
/** Per-process API admission; streaming frames do not consume request slots. */
export const API_REQUEST_POLICY = Object.freeze({
  windowMs: 60_000, requests: 600, mutations: 120, maxPeers: 4096,
});
export const LAN_SECURITY_POLICY = Object.freeze({
  lanSessionTtlMs: 28_800_000, lanMaxSessions: 256,
  lanAuthWindowMs: 60_000, lanAuthMaxFailures: 10,
  lanAuthMaxBuckets: 4096, lanTokenMaxBytes: 4096,
});
export const GROK_PLANNER_MODELS = [
  DEFAULT_GROK_PLANNER_MODEL,
  "grok-4.6",
  "grok-4.5",
  "gpt-5.6-luna",
  "gpt-5.6-terra",
  "gpt-5.6-sol",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
] as const;

const preview = process.env.IMGGEN2_OFFLINE_PREVIEW === "1";
const packageRoot = dirname(fileURLToPath(import.meta.url));
const env = preview ? previewConfigEnvironment(process.env, packageRoot) : process.env;
const configDir = resolveConfigDir(env);

// ── Optional config.json layer ─────────────────────────────────────────
// Users can drop `${configDir}/config.json` to override defaults without
// setting env vars. Shape: same as the `config` object below (partial).
function loadConfigJson() {
  const candidates = [
    join(configDir, "config.json"),
    join(packageRoot, ".heituz", "config.json"),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const raw = readFileSync(p, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { values: parsed, source: p };
    } catch {
      // ignore malformed config.json; env+defaults still apply
    }
  }
  return { values: {}, source: null };
}
const loadedFileConfig = preview ? { values: {}, source: null } : loadConfigJson();
const fileCfg = loadedFileConfig.values;
const mpwAutoUpdateFallback = mpwAutoUpdateDefault(readDistribution(packageRoot));
const mpwAutoUpdate = resolveMpwAutoUpdateSetting({ envValue: env.IMGGEN2_MPW_AUTO_UPDATE, fileValue: fileCfg.mpw?.autoUpdate, defaultValue: mpwAutoUpdateFallback });
export const CONFIG_SOURCE_FILE = loadedFileConfig.source;
const publicOriginsEnv = env.IMGGEN2_PUBLIC_ORIGINS;
const publicOriginsFile = fileCfg.server?.publicOrigins;

type Pickable = string | number | boolean | undefined;

function firstDefined(...vals: Pickable[]): Pickable {
  return vals.find((v) => v !== undefined && v !== "");
}
function pickInt(envVal: Pickable, fileVal: Pickable, fallback: number): number {
  const candidate = firstDefined(envVal, fileVal);
  if (candidate === undefined) return fallback;
  const n = Number(candidate);
  return Number.isFinite(n) ? n : fallback;
}
function pickPositiveInt(envVal: Pickable, fileVal: Pickable, fallback: number): number {
  const n = pickInt(envVal, fileVal, fallback);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function pickStr(envVal: Pickable, fileVal: Pickable, fallback: string): string {
  return (firstDefined(envVal, fileVal) ?? fallback) as string;
}
export const DEFAULT_PRESET_FEED_URL = "https://heituz-feed.203.0.113.10.sslip.io/preset-feed/feed.json";
function presetFeedUrl(setting: string): string {
  const value = setting.trim();
  return value.toLowerCase() === "off" ? "" : value;
}
function pickBool(envVal: Pickable, fileVal: Pickable, fallback: boolean): boolean {
  const v = firstDefined(envVal, fileVal);
  if (v === undefined) return fallback;
  if (typeof v === "boolean") return v;
  const s = String(v).toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function promptBuilderBackend(raw: string): PromptBuilderBackend {
  return PROMPT_BUILDER_BACKENDS.includes(raw as PromptBuilderBackend)
    ? raw as PromptBuilderBackend
    : "auto";
}

const selectedPromptBuilderBackend = promptBuilderBackend(
  pickStr(env.IMGGEN2_PROMPT_BUILDER_BACKEND, fileCfg.promptBuilder?.backend, "auto"),
);
const selectedPromptBuilderModel = pickStr(
  env.IMGGEN2_PROMPT_BUILDER_MODEL,
  fileCfg.promptBuilder?.model,
  DEFAULT_PROMPT_BUILDER_MODELS[selectedPromptBuilderBackend],
);

export function defaultLogLevelForEnv(runtimeEnv = env) {
  return runtimeEnv.IMGGEN2_DEV === "1" ? "debug" : "info";
}

export const config = {
  cloud: {
    url: pickStr(env.IMGGEN2_CLOUD_URL, fileCfg.cloud?.url, "").trim(),
    loginTimeoutMs: 180_000,
    bridgeTimeoutMs: 30_000,
  },
  security: LAN_SECURITY_POLICY,
  update: {
    registry: (env.IMGGEN2_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, ""),
    freshMs: 20 * 60 * 60_000,
    staleMs: 40 * 60 * 60_000,
    tickMs: 60 * 60_000,
    backoffMinMs: 60_000,
    backoffMaxMs: 60 * 60_000,
    timeoutMs: 8_000,
    disabled: env.IMGGEN2_DISABLE_UPDATE_CHECK === "1",
  },
  diagnostics: {
    keyTimeoutMs: Math.min(30000, pickPositiveInt(env.IMGGEN2_DIAGNOSTIC_KEY_TIMEOUT_MS, fileCfg.diagnostics?.keyTimeoutMs, 5000)),
    runtimeTimeoutMs: Math.min(30000, pickPositiveInt(env.IMGGEN2_DIAGNOSTIC_RUNTIME_TIMEOUT_MS, fileCfg.diagnostics?.runtimeTimeoutMs, 1500)),
  },
  server: {
    // Accept both IMGGEN2_PORT and legacy PORT.
    port: pickInt(firstDefined(env.IMGGEN2_PORT, env.PORT), fileCfg.server?.port, 47333),
    // Background starts pin the port: a busy port is an error, never a silent hop.
    strictPort: env.IMGGEN2_STRICT_PORT === "1",
    host: pickStr(env.IMGGEN2_HOST, fileCfg.server?.host, "127.0.0.1"),
    lanToken: env.IMGGEN2_LAN_TOKEN || "",
    // Lazy validation permits config rm to repair a bad file-layer value.
    // Access policy snapshots this before listening; inputs stay import-time fixed.
    get publicOrigins(): readonly string[] {
      try {
        return parsePublicOrigins(publicOriginsEnv === undefined
          ? (publicOriginsFile === undefined ? [] : publicOriginsFile) : JSON.parse(publicOriginsEnv));
      } catch {
        throw Object.assign(new Error("IMGGEN2_PUBLIC_ORIGINS must be an array of exact HTTP(S) origins."), {
          code: "INVALID_PUBLIC_ORIGINS", status: 400,
        });
      }
    },
    bodyLimit: pickStr(env.IMGGEN2_BODY_LIMIT, fileCfg.server?.bodyLimit, "50mb"),
  },
  // Transfer compression of ui/dist text assets (lib/uiStaticCompression.ts).
  uiStatic: {
    // IMGGEN2_DISABLE_UI_COMPRESSION=1 serves every asset uncompressed, as before.
    compression: !pickBool(env.IMGGEN2_DISABLE_UI_COMPRESSION, fileCfg.uiStatic?.disableCompression, false),
    minBytes: pickPositiveInt(env.IMGGEN2_UI_COMPRESSION_MIN_BYTES, fileCfg.uiStatic?.minBytes, 1024),
    maxSourceBytes: pickPositiveInt(env.IMGGEN2_UI_COMPRESSION_MAX_SOURCE_BYTES, fileCfg.uiStatic?.maxSourceBytes, 4 * 1024 * 1024),
    cacheMaxBytes: pickPositiveInt(env.IMGGEN2_UI_COMPRESSION_CACHE_MAX_BYTES, fileCfg.uiStatic?.cacheMaxBytes, 16 * 1024 * 1024),
    // 9 costs about 40 ms for a 1.2 MB chunk; 11 saves 8% more bytes and takes over a second.
    brotliQuality: Math.min(11, Math.max(0, Math.trunc(pickInt(env.IMGGEN2_UI_COMPRESSION_BROTLI_QUALITY, fileCfg.uiStatic?.brotliQuality, 9)))),
  },
  limits: {
    maxRefB64Bytes: pickInt(env.IMGGEN2_MAX_REF_B64_BYTES, fileCfg.limits?.maxRefB64Bytes, 7 * 1024 * 1024),
    maxMetadataReadB64Bytes: pickInt(
      env.IMGGEN2_MAX_METADATA_READ_B64_BYTES,
      fileCfg.limits?.maxMetadataReadB64Bytes,
      12 * 1024 * 1024,
    ),
    // Browser-encoded 4096x4096 PNGs reach 40-55 MiB; only the canvas version upload route reads this.
    canvasVersionMaxBytes: pickPositiveInt(env.IMGGEN2_CANVAS_VERSION_MAX_BYTES, fileCfg.limits?.canvasVersionMaxBytes, 100 * 1024 * 1024),
    // The app-wide ceiling on references per request. 16 is the largest figure any lane takes (GPT, measured 2026-10-15, live matrix
    // A40); a lane that takes fewer keeps its own smaller limit (registry `referenceLimits`: Grok 5, Gemini 3, ...), see lib/modelCapabilities.ts.
    maxRefCount: pickInt(env.IMGGEN2_MAX_REF_COUNT, fileCfg.limits?.maxRefCount, 16),
    maxGeneratedImages: pickInt(env.IMGGEN2_MAX_GENERATED_IMAGES, fileCfg.limits?.maxGeneratedImages, 24),
    maxParallel: pickInt(env.IMGGEN2_MAX_PARALLEL, fileCfg.limits?.maxParallel, 24),
    graphMaxNodes: pickInt(env.IMGGEN2_GRAPH_MAX_NODES, fileCfg.limits?.graphMaxNodes, 500),
    graphMaxEdges: pickInt(env.IMGGEN2_GRAPH_MAX_EDGES, fileCfg.limits?.graphMaxEdges, 1000),
    promptImportMaxFileBytes: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_FILE_BYTES,
      fileCfg.limits?.promptImportMaxFileBytes,
      512 * 1024,
    ),
    promptImportMaxCandidatesPerFile: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_CANDIDATES_PER_FILE,
      fileCfg.limits?.promptImportMaxCandidatesPerFile,
      100,
    ),
    promptImportMaxCandidatesPerImport: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_CANDIDATES_PER_IMPORT,
      fileCfg.limits?.promptImportMaxCandidatesPerImport,
      100,
    ),
    promptImportFetchTimeoutMs: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_FETCH_TIMEOUT_MS,
      fileCfg.limits?.promptImportFetchTimeoutMs,
      8000,
    ),
    promptImportMaxCandidateChars: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_CANDIDATE_CHARS,
      fileCfg.limits?.promptImportMaxCandidateChars,
      12000,
    ),
    promptImportMinCandidateChars: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MIN_CANDIDATE_CHARS,
      fileCfg.limits?.promptImportMinCandidateChars,
      40,
    ),
    promptImportMaxSourceCharsScanned: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_SOURCE_CHARS_SCANNED,
      fileCfg.limits?.promptImportMaxSourceCharsScanned,
      512 * 1024,
    ),
    promptImportMaxRepoIndexFiles: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_REPO_INDEX_FILES,
      fileCfg.limits?.promptImportMaxRepoIndexFiles,
      500,
    ),
    promptImportCuratedSearchLimit: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_CURATED_SEARCH_LIMIT,
      fileCfg.limits?.promptImportCuratedSearchLimit,
      50,
    ),
    promptImportIndexCacheTtlMs: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_INDEX_CACHE_TTL_MS,
      fileCfg.limits?.promptImportIndexCacheTtlMs,
      24 * 60 * 60 * 1000,
    ),
    promptImportMaxFolderFiles: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_FOLDER_FILES,
      fileCfg.limits?.promptImportMaxFolderFiles,
      100,
    ),
    promptImportMaxFolderPreviewFiles: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_MAX_FOLDER_PREVIEW_FILES,
      fileCfg.limits?.promptImportMaxFolderPreviewFiles,
      20,
    ),
    promptImportDiscoverySearchLimit: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_DISCOVERY_SEARCH_LIMIT,
      fileCfg.limits?.promptImportDiscoverySearchLimit,
      20,
    ),
    promptImportDiscoveryCacheTtlMs: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_DISCOVERY_CACHE_TTL_MS,
      fileCfg.limits?.promptImportDiscoveryCacheTtlMs,
      60 * 60 * 1000,
    ),
    promptImportDiscoveryMaxQueries: pickInt(
      env.IMGGEN2_PROMPT_IMPORT_DISCOVERY_MAX_QUERIES,
      fileCfg.limits?.promptImportDiscoveryMaxQueries,
      5,
    ),
  },
  history: {
    defaultPageSize: pickInt(
      env.IMGGEN2_HISTORY_PAGE_SIZE,
      fileCfg.history?.defaultPageSize ?? fileCfg.limits?.historyDefaultPageSize,
      50,
    ),
    maxPageCap: pickInt(
      env.IMGGEN2_HISTORY_MAX_PAGE,
      fileCfg.history?.maxPageCap ?? fileCfg.limits?.historyMaxPageCap,
      500,
    ),
  },
  oauth: {
    // Accept both IMGGEN2_OAUTH_PROXY_PORT and legacy OAUTH_PORT.
    proxyPort: pickInt(firstDefined(env.IMGGEN2_OAUTH_PROXY_PORT, env.OAUTH_PORT), fileCfg.oauth?.proxyPort, 10531),
    // IMGGEN2_NO_OAUTH_PROXY=1 disables auto-start; default is auto-start enabled.
    autoStart: !pickBool(env.IMGGEN2_NO_OAUTH_PROXY, fileCfg.oauth?.disableAutoStart, false),
    // GPT OAuth calls the Codex backend directly (lib/codexBackend). The base URL and client
    // version are overridable for tests and for pinning a Codex build; the version otherwise
    // follows the latest published @openai/codex, which gates the model roster.
    codexBaseUrl: pickStr(env.IMGGEN2_CODEX_BASE_URL, fileCfg.oauth?.codexBaseUrl, "https://chatgpt.com/backend-api/codex"),
    codexClientVersion: pickStr(env.IMGGEN2_CODEX_CLIENT_VERSION, fileCfg.oauth?.codexClientVersion, ""),
    statusTimeoutMs: pickInt(env.IMGGEN2_OAUTH_STATUS_TIMEOUT_MS, fileCfg.oauth?.statusTimeoutMs, 3000),
    generationTimeoutMs: pickInt(
      env.IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS,
      fileCfg.oauth?.generationTimeoutMs,
      400 * 1000,
    ),
    restartDelayMs: pickInt(env.IMGGEN2_OAUTH_RESTART_DELAY_MS, fileCfg.oauth?.restartDelayMs, 5000),
    // The image lane never resends after a 429; only maxDelayMs acts on it (429 classification cap).
    // baseDelayMs and maxTotalWaitMs serve callers that opt in to resending (lib/oauthRateLimit.ts).
    rateLimitRetry: {
      baseDelayMs: pickInt(env.IMGGEN2_OAUTH_RATE_RETRY_BASE_MS, fileCfg.oauth?.rateLimitRetry?.baseDelayMs, 8000),
      maxDelayMs: pickInt(env.IMGGEN2_OAUTH_RATE_RETRY_MAX_MS, fileCfg.oauth?.rateLimitRetry?.maxDelayMs, 45_000),
      maxTotalWaitMs: pickInt(env.IMGGEN2_OAUTH_RATE_RETRY_TOTAL_MS, fileCfg.oauth?.rateLimitRetry?.maxTotalWaitMs, 120_000),
    },
    // Provider-backed masked edit is off until upstream STEP-0 verification is recorded.
    maskedEditEnabled: pickBool(
      env.IMGGEN2_OAUTH_MASKED_EDIT_ENABLED,
      fileCfg.oauth?.maskedEditEnabled,
      false,
    ),
    forceImageToolChoice: pickBool(
      env.IMGGEN2_OAUTH_FORCE_IMAGE_TOOL_CHOICE,
      fileCfg.oauth?.forceImageToolChoice,
      true,
    ),
    researchSuffix: pickStr(
      env.IMGGEN2_RESEARCH_SUFFIX,
      fileCfg.oauth?.researchSuffix,
      "\n\nIf factual visual accuracy is required and the user's prompt or attached visual context is not already sufficient, use at least one concise web_search call for references before generating. If the user's prompt is already visually sufficient, do not search, rewrite, translate, summarize, or add clarifiers; pass the user's prompt through as the image_generation prompt argument.",
    ),
    validModeration: new Set(
      Array.isArray(fileCfg.oauth?.validModeration) && fileCfg.oauth.validModeration.length
        ? fileCfg.oauth.validModeration
        : ["auto", "low"],
    ),
  },
  imageLane: readImageLaneConfig(env, fileCfg),
  promptBuilder: {
    backend: selectedPromptBuilderBackend,
    model: PROMPT_BUILDER_MODELS[selectedPromptBuilderBackend].includes(selectedPromptBuilderModel)
      ? selectedPromptBuilderModel
      : DEFAULT_PROMPT_BUILDER_MODELS[selectedPromptBuilderBackend],
  },
  github: {
    token: pickStr(env.IMGGEN2_GITHUB_TOKEN, fileCfg.github?.token, ""),
  },
  storage: {
    configDir,
    packageRoot,
    generatedDir: pickStr(env.IMGGEN2_GENERATED_DIR, fileCfg.storage?.generatedDir, env.IMGGEN2_CONFIG_DIR ? join(configDir, "generated") : defaultLibraryDir()),
    recoveryDir: pickStr(env.IMGGEN2_RECOVERY_DIR, fileCfg.storage?.recoveryDir, join(configDir, "recovery")),
    trashDir: pickStr(env.IMGGEN2_TRASH_DIR, fileCfg.storage?.trashDir, join(configDir, "generated", ".trash")),
    generatedDirName: pickStr(env.IMGGEN2_GENERATED_DIRNAME, fileCfg.storage?.generatedDirName, "generated"),
    trashDirName: pickStr(env.IMGGEN2_TRASH_DIRNAME, fileCfg.storage?.trashDirName, ".trash"),
    dbPath: pickStr(env.IMGGEN2_DB_PATH, fileCfg.storage?.dbPath, join(configDir, "sessions.db")),
    promptImportIndexCacheFile: pickStr(
      env.IMGGEN2_PROMPT_IMPORT_INDEX_CACHE_FILE,
      fileCfg.storage?.promptImportIndexCacheFile,
      join(configDir, "prompt-import-index.json"),
    ),
    promptImportDiscoveryRegistryFile: pickStr(
      env.IMGGEN2_PROMPT_IMPORT_DISCOVERY_REGISTRY_FILE,
      fileCfg.storage?.promptImportDiscoveryRegistryFile,
      join(configDir, "prompt-import-discovery.json"),
    ),
    configFile: join(configDir, "config.json"),
    advertiseFile: pickStr(env.IMGGEN2_ADVERTISE_FILE, fileCfg.storage?.advertiseFile, join(configDir, "server.json")),
    generationRequestLogFile: pickStr(
      env.IMGGEN2_GENERATION_REQUEST_LOG_FILE,
      fileCfg.storage?.generationRequestLogFile,
      join(configDir, "generation-request-log.json"),
    ),
    staticMaxAge: pickStr(env.IMGGEN2_STATIC_MAX_AGE, fileCfg.storage?.staticMaxAge, "1y"),
  },
  ids: {
    generatedHexBytes: pickInt(env.IMGGEN2_GENERATED_HEX_BYTES, fileCfg.ids?.generatedHexBytes, 4),
    nodeHexBytes: pickInt(env.IMGGEN2_NODE_HEX_BYTES, fileCfg.ids?.nodeHexBytes, 5),
  },
  inflight: {
    // Must exceed the longest legal request. Grok video can legitimately run ~70 min
    // (planning + start + poll + poll overshoot + download), and purgeStaleJobs() drops the
    // job row without aborting its worker, so a 10-minute TTL used to erase live jobs
    // mid-flight.
    // devlog/_plan/260817_grok_video_planner_timeout/010_timeout_budgets.md
    ttlMs: pickInt(env.IMGGEN2_INFLIGHT_TTL_MS, fileCfg.inflight?.ttlMs, 90 * 60 * 1000),
    reapMs: pickInt(env.IMGGEN2_INFLIGHT_REAP_MS, fileCfg.inflight?.reapMs, 60 * 1000),
    terminalTtlMs: pickInt(env.IMGGEN2_INFLIGHT_TERMINAL_TTL_MS, fileCfg.inflight?.terminalTtlMs, 5 * 60 * 1000),
  },
  engine: {
    // How often the running app looks again at attempts whose owning process may have died.
    foreignSweepMs: pickPositiveInt(env.IMGGEN2_ENGINE_FOREIGN_SWEEP_MS, fileCfg.engine?.foreignSweepMs, 60 * 1000),
    // A staging file that no attempt's commit intent names is removed only after this long. It can hold a
    // paid result, so the default is a week.
    stagingOrphanMinAgeMs: pickPositiveInt(env.IMGGEN2_STAGING_ORPHAN_MIN_AGE_MS, fileCfg.engine?.stagingOrphanMinAgeMs, 7 * 24 * 60 * 60 * 1000),
    // How many independent steps of one upstream/dirty run may be in flight at once. The default is 1: after a failure
    // or a step in doubt, at most one step is still out that nobody asked for, and the results arrive in plan order.
    runConcurrency: pickPositiveInt(env.IMGGEN2_ENGINE_RUN_CONCURRENCY, fileCfg.engine?.runConcurrency, 1),
  },
  // The fal queue lane (lib/fal). Every number that shapes a request or a wait lives here, not in the lane's code.
  fal: {
    oracleKieCollector: env.IMGGEN2_KIE_COMPLETED_COLLECTOR === "oracle",
    // How long fal keeps the files it made for a request (X-Fal-Object-Lifecycle-Preference). The window in which a
    // result can still be fetched again after the app lost it; the development default is a week.
    objectLifecycleSeconds: pickPositiveInt(env.IMGGEN2_FAL_OBJECT_LIFECYCLE_SECONDS, fileCfg.fal?.objectLifecycleSeconds, 7 * 24 * 60 * 60),
    // How long a request may wait in fal's queue before it is started (X-Fal-Request-Start-Timeout).
    requestStartTimeoutSeconds: pickPositiveInt(env.IMGGEN2_FAL_START_TIMEOUT_SECONDS, fileCfg.fal?.requestStartTimeoutSeconds, 300),
    // Upper bound of one request body, data-URI references included.
    maxBodyBytes: pickPositiveInt(env.IMGGEN2_FAL_MAX_BODY_BYTES, fileCfg.fal?.maxBodyBytes, 24 * 1024 * 1024),
    // A reference image is re-encoded below this size (base64 characters) before it becomes a data URI.
    // Same as the per-image limit of the KIE cloud job contract (shared/cloud/jobs.ts); every supply path sends at this size, so the plan check (lib/fal/constraint.ts) counts it too.
    referenceMaxB64Bytes: pickPositiveInt(env.IMGGEN2_FAL_REFERENCE_MAX_B64_BYTES, fileCfg.fal?.referenceMaxB64Bytes, 1_000_000),
    pollInitialMs: pickPositiveInt(env.IMGGEN2_FAL_POLL_INITIAL_MS, fileCfg.fal?.pollInitialMs, 1500),
    pollMaxMs: pickPositiveInt(env.IMGGEN2_FAL_POLL_MAX_MS, fileCfg.fal?.pollMaxMs, 5000),
    // A status or result GET that fails is tried this many times before the attempt is parked for a lookup.
    lookupAttempts: pickPositiveInt(env.IMGGEN2_FAL_LOOKUP_ATTEMPTS, fileCfg.fal?.lookupAttempts, 5),
    // The wait between those tries doubles from this value up to lookupRetryMaxMs; a Retry-After from fal sets the wait (up to retryAfterMaxMs).
    lookupRetryDelayMs: pickInt(env.IMGGEN2_FAL_LOOKUP_RETRY_DELAY_MS, fileCfg.fal?.lookupRetryDelayMs, 250),
    lookupRetryMaxMs: pickPositiveInt(env.IMGGEN2_FAL_LOOKUP_RETRY_MAX_MS, fileCfg.fal?.lookupRetryMaxMs, 4000),
    retryAfterMaxMs: pickPositiveInt(env.IMGGEN2_FAL_RETRY_AFTER_MAX_MS, fileCfg.fal?.retryAfterMaxMs, 30 * 1000),
    cancelTimeoutMs: pickPositiveInt(env.IMGGEN2_FAL_CANCEL_TIMEOUT_MS, fileCfg.fal?.cancelTimeoutMs, 5000),
    // A file that is gone is "expired" only this long after the lifecycle ran out, so a clock error never gives a result up early.
    expiryGraceMs: pickInt(env.IMGGEN2_FAL_EXPIRY_GRACE_MS, fileCfg.fal?.expiryGraceMs, 60 * 60 * 1000),
    // fal keeps a request's JSON for 30 days; after that its result record cannot be fetched either.
    recordRetentionMs: pickPositiveInt(env.IMGGEN2_FAL_RECORD_RETENTION_MS, fileCfg.fal?.recordRetentionMs, 30 * 24 * 60 * 60 * 1000),
    // The same request that fal ended in failure while possibly charging for it (input rejected, content policy, no image) is not sent again
    // once it has done so this many times within the window. Each try may cost money and ends the same way.
    chargeableFailureLimit: pickPositiveInt(env.IMGGEN2_FAL_CHARGEABLE_FAILURE_LIMIT, fileCfg.fal?.chargeableFailureLimit, 2),
    chargeableFailureWindowMs: pickPositiveInt(env.IMGGEN2_FAL_CHARGEABLE_FAILURE_WINDOW_MS, fileCfg.fal?.chargeableFailureWindowMs, 24 * 60 * 60 * 1000),
  },
  trash: {
    ttlMs: pickInt(env.IMGGEN2_TRASH_TTL_MS, fileCfg.trash?.ttlMs, 10_000),
  },
  // The preset feed (routes/presetFeed.ts): a folder with feed.json and thumbs/ written by
  // scripts/presets/export-threads-feed.mjs. Read only; a missing folder just means the app has no styles to show.
  presets: {
    feedDir: pickStr(env.IMGGEN2_PRESET_FEED_DIR, fileCfg.presets?.feedDir, join(configDir, "preset-feed")),
    // The hosted copy of the feed (lib/presetFeed/remoteFeedSource.ts): the https address of its feed.json. Defaults to the
    // Oracle host; "off" means the app only reads the local folder. Anything but
    // https is refused when the source is built.
    feedUrl: presetFeedUrl(pickStr(env.IMGGEN2_PRESET_FEED_URL, fileCfg.presets?.feedUrl, DEFAULT_PRESET_FEED_URL)),
    // Where the downloaded copy is kept (feed.json, its ETag and thumbs/). Not configurable: it is the app's own cache.
    feedCacheDir: join(configDir, "preset-feed-cache"),
    // How often the server asks the host whether the feed changed (at least a minute apart; the first check is at start).
    feedRefreshMs: Math.max(60_000, pickPositiveInt(env.IMGGEN2_PRESET_FEED_REFRESH_MS, fileCfg.presets?.feedRefreshMs, 6 * 60 * 60 * 1000)),
    // Download limits: feed.json, one thumbnail, and all thumbnails the feed names together.
    feedMaxBytes: pickPositiveInt(env.IMGGEN2_PRESET_FEED_MAX_BYTES, fileCfg.presets?.feedMaxBytes, 8 * 1024 * 1024),
    feedThumbMaxBytes: pickPositiveInt(env.IMGGEN2_PRESET_FEED_THUMB_MAX_BYTES, fileCfg.presets?.feedThumbMaxBytes, 2 * 1024 * 1024),
    feedThumbsMaxBytes: pickPositiveInt(env.IMGGEN2_PRESET_FEED_THUMBS_MAX_BYTES, fileCfg.presets?.feedThumbsMaxBytes, 256 * 1024 * 1024),
  },
  // MPW releases fetched while the app runs (lib/mpw/updater.ts): one check after the
  // server starts, and a release it fetched is used from the next start. On by default in the product build only (a checkout
  // asks no host unless told to), and always off in the offline preview. The source and the default are what the settings show.
  mpw: {
    autoUpdate: !preview && mpwAutoUpdate.value,
    autoUpdateSource: mpwAutoUpdate.source,
    autoUpdateDefault: mpwAutoUpdateFallback,
  },
  styleSheet: {
    maxPrefix: pickInt(env.IMGGEN2_STYLE_SHEET_MAX_PREFIX, fileCfg.styleSheet?.maxPrefix, 4000),
    model: pickStr(env.IMGGEN2_STYLE_MODEL, fileCfg.styleSheet?.model, "gpt-6.2-sol"), // runs on the API-key client (lib/styleSheet.ts)
  },
  imageModels: {
    // A saved pre-GPT-6 default maps onto its GPT-6 tier so every reader sees an id the lane lists.
    default: migrateOAuthImageModel(pickStr(env.IMGGEN2_IMAGE_MODEL_DEFAULT, fileCfg.imageModels?.default, FALLBACK_IMAGE_MODEL)),
    valid: deriveSupportedImageModels("oauth"),
    unsupported: deriveUnsupportedImageModels(),
    reasoningEffort: pickStr(
      env.IMGGEN2_REASONING_EFFORT,
      fileCfg.imageModels?.reasoningEffort,
      // The subscription planner only passes the prompt through to the renderer, so it runs without reasoning.
      "none",
    ),
    validReasoningEfforts: new Set(["none", "low", "medium", "high", "xhigh", "max"]),
  },
  apiProvider: {
    /** The OpenAI API-key lane's own image models (GPT OAuth keeps only GPT-6). */
    validImageModels: deriveSupportedImageModels("api"),
    defaultImageModel: pickStr(
      env.IMGGEN2_API_IMAGE_MODEL_DEFAULT,
      fileCfg.apiProvider?.defaultImageModel,
      "gpt-6.2-sol",
    ),
    defaultReasoningEffort: pickStr(
      env.IMGGEN2_API_REASONING_EFFORT,
      fileCfg.apiProvider?.defaultReasoningEffort,
      // The app always sent medium on this lane; requests that leave the effort out now get the same.
      "medium",
    ),
    defaultSize: pickStr(env.IMGGEN2_API_IMAGE_SIZE, fileCfg.apiProvider?.defaultSize, "1024x1024"),
    allowWebSearch: pickBool(env.IMGGEN2_API_ALLOW_WEB_SEARCH, fileCfg.apiProvider?.allowWebSearch, true),
  },
  grokProvider: {
    // The image planner (lib/grokImagePlanner.ts) rewrites a prompt and runs a forced web search before every image.
    // Prompt refinement is the app's MPW job, so it is off by default and the user's own sentence goes to grok-imagine as written.
    // Switch it on to get the old behavior back. The video planner is a separate stage and does not read this flag.
    planner: pickBool(env.IMGGEN2_GROK_PLANNER, fileCfg.grokProvider?.planner, false),
    // What the app's quality `high` becomes on the wire for grok-imagine-image-2.0: "auto" (the long-standing mapping) or "high"
    // as it is. Only the upstream body differs; the plan hash names the app's own quality value. Anything else reads as "auto".
    qualityHigh: pickStr(env.IMGGEN2_GROK_QUALITY_HIGH, fileCfg.grokProvider?.qualityHigh, "auto").trim().toLowerCase() === "high" ? "high" as const : "auto" as const,
    plannerModel: pickStr(env.IMGGEN2_GROK_PLANNER_MODEL, fileCfg.grokProvider?.plannerModel, DEFAULT_GROK_PLANNER_MODEL),
    // Measured 260817: the forced web_search brief takes 70-73 s idle / 44-79 s concurrent,
    // and the planner tool call 9-32 s idle / 28-41 s concurrent. But the reported failure
    // was a planner call that STALLED for its entire 300 s budget while an isolated probe
    // of the same payload answered in 32 s. Budgets are therefore calibrated against the
    // stall, not the probe: 900 s is 3x the observed stall.
    // devlog/_plan/260817_grok_video_planner_timeout/010_timeout_budgets.md
    plannerTimeoutMs: pickInt(env.IMGGEN2_GROK_PLANNER_TIMEOUT_MS, fileCfg.grokProvider?.plannerTimeoutMs, 900_000),
    // The web-search brief gets its own bound: it is an enhancement, not a requirement, so
    // it degrades instead of failing the request (lib/grokVideoAdapter.ts).
    searchTimeoutMs: pickInt(env.IMGGEN2_GROK_SEARCH_TIMEOUT_MS, fileCfg.grokProvider?.searchTimeoutMs, 300_000),
    // Wired ceiling on search + planner combined, so the two stages cannot sum unbounded.
    // It must be STRICTLY greater than searchTimeoutMs + plannerTimeoutMs (invariant enforced
    // by tests): if it equals the sum, a slow search followed by a stalled planner lands both
    // timers together, the phase ceiling wins the race, and the local planner fallback never
    // runs. The margin exists so the planner's own timeout always fires first.
    videoPlanTotalTimeoutMs: pickInt(env.IMGGEN2_GROK_VIDEO_PLAN_TOTAL_TIMEOUT_MS, fileCfg.grokProvider?.videoPlanTotalTimeoutMs, 1_500_000),
    defaultImageModel: pickStr(env.IMGGEN2_GROK_IMAGE_MODEL_DEFAULT, fileCfg.grokProvider?.defaultImageModel, "grok-imagine-image-2.0"),
    // grok-imagine-image-2.0 measured 43-97 s per image; 2k/batch requests run longer,
    // so the image call gets the same generous 300 s ceiling as the planner.
    generationTimeoutMs: pickInt(env.IMGGEN2_GROK_GENERATION_TIMEOUT_MS, fileCfg.grokProvider?.generationTimeoutMs, 300_000),
    statusTimeoutMs: pickInt(env.IMGGEN2_GROK_STATUS_TIMEOUT_MS, fileCfg.grokProvider?.statusTimeoutMs, 3000),
    defaultVideoModel: pickStr(env.IMGGEN2_GROK_VIDEO_MODEL_DEFAULT, fileCfg.grokProvider?.defaultVideoModel, "grok-imagine-video-1.5"),
    videoStartTimeoutMs: pickInt(env.IMGGEN2_GROK_VIDEO_START_TIMEOUT_MS, fileCfg.grokProvider?.videoStartTimeoutMs, 300_000),
    videoPollIntervalMs: pickInt(env.IMGGEN2_GROK_VIDEO_POLL_INTERVAL_MS, fileCfg.grokProvider?.videoPollIntervalMs, 5_000),
    videoPollMaxConsecutiveErrors: pickInt(env.IMGGEN2_GROK_VIDEO_POLL_MAX_ERRORS, fileCfg.grokProvider?.videoPollMaxConsecutiveErrors, 5),
    videoTimeoutMs: pickInt(env.IMGGEN2_GROK_VIDEO_TIMEOUT_MS, fileCfg.grokProvider?.videoTimeoutMs, 1_800_000),
    videoDownloadTimeoutMs: pickInt(env.IMGGEN2_GROK_VIDEO_DOWNLOAD_TIMEOUT_MS, fileCfg.grokProvider?.videoDownloadTimeoutMs, 300_000),
  },
  // Direct MiniMax image-generation provider (text-to-image / image-to-image).
  // Region selects the global (.io) or China (.minimaxi.com) OpenAI-compatible
  // base URL; the regional fields are shared with the MiniMax text endpoints.
  minimaxProvider: {
    defaultImageModel: pickStr(env.IMGGEN2_MINIMAX_IMAGE_MODEL_DEFAULT, fileCfg.minimaxProvider?.defaultImageModel, "image-01"),
    region: pickStr(env.IMGGEN2_MINIMAX_REGION, fileCfg.minimaxProvider?.region, "global_en"),
    globalBaseUrl: pickStr(env.IMGGEN2_MINIMAX_GLOBAL_BASE_URL, fileCfg.minimaxProvider?.globalBaseUrl, "https://api.minimax.io/v1"),
    cnBaseUrl: pickStr(env.IMGGEN2_MINIMAX_CN_BASE_URL, fileCfg.minimaxProvider?.cnBaseUrl, "https://api.minimaxi.com/v1"),
    generationTimeoutMs: pickInt(env.IMGGEN2_MINIMAX_GENERATION_TIMEOUT_MS, fileCfg.minimaxProvider?.generationTimeoutMs, 120_000),
  },
  // Direct NovelAI image-generation provider. Generation lives on the image
  // host; account/subscription and key validation live on the api host, so a
  // key check never spends Anlas.
  naiProvider: {
    defaultImageModel: pickStr(env.IMGGEN2_NAI_IMAGE_MODEL_DEFAULT, fileCfg.naiProvider?.defaultImageModel, "nai-diffusion-5-full"),
    baseUrl: pickStr(env.IMGGEN2_NAI_BASE_URL, fileCfg.naiProvider?.baseUrl, "https://image.novelai.net"),
    // Same host as generation: NovelAI migrated /user/* onto the image host.
    accountBaseUrl: pickStr(env.IMGGEN2_NAI_ACCOUNT_BASE_URL, fileCfg.naiProvider?.accountBaseUrl, "https://image.novelai.net"),
    generationTimeoutMs: pickInt(env.IMGGEN2_NAI_GENERATION_TIMEOUT_MS, fileCfg.naiProvider?.generationTimeoutMs, 180_000),
    // 23 matches the reference client's V4.5/V5 preset and stays under the
    // Opus free-tier ceiling of 28 steps.
    defaultSteps: pickInt(env.IMGGEN2_NAI_DEFAULT_STEPS, fileCfg.naiProvider?.defaultSteps, 23),
    defaultScale: pickInt(env.IMGGEN2_NAI_DEFAULT_SCALE, fileCfg.naiProvider?.defaultScale, 5),
    defaultSampler: pickStr(env.IMGGEN2_NAI_DEFAULT_SAMPLER, fileCfg.naiProvider?.defaultSampler, "k_euler_ancestral"),
    defaultNoiseSchedule: pickStr(env.IMGGEN2_NAI_DEFAULT_NOISE_SCHEDULE, fileCfg.naiProvider?.defaultNoiseSchedule, "karras"),
    defaultAutoSmea: pickBool(env.IMGGEN2_NAI_DEFAULT_AUTO_SMEA, fileCfg.naiProvider?.defaultAutoSmea, false),
    defaultDecrisper: pickBool(env.IMGGEN2_NAI_DEFAULT_DECRISPER, fileCfg.naiProvider?.defaultDecrisper, false),
  },
  log: {
    level: pickStr(env.IMGGEN2_LOG_LEVEL, fileCfg.log?.level, defaultLogLevelForEnv(env)),
    pretty: env.NODE_ENV !== "production",
  },
  features: {
    // Masked edits restore the source wherever the mask is opaque, because GPT Image
    // treats the mask as guidance and may redraw the kept area. Opt out with
    // IMGGEN2_PRESERVE_OUTSIDE_MASK=0 to keep the raw provider result.
    preserveOutsideMask: pickBool(env.IMGGEN2_PRESERVE_OUTSIDE_MASK, fileCfg.features?.preserveOutsideMask, true),
  },
  agentPlanner: {
    enabled: pickBool(env.IMGGEN2_AGENT_PLANNER_ENABLED, fileCfg.agentPlanner?.enabled, true),
    timeoutMs: pickInt(env.IMGGEN2_AGENT_PLANNER_TIMEOUT_MS, fileCfg.agentPlanner?.timeoutMs, 30_000),
    // How many pictures a new conversation may decide on by itself. The screen has no control for it any more, so the
    // default is the count that needs no confirmation; a conversation that stored its own value keeps it.
    defaultMaxAutoVariants: pickPositiveInt(
      env.IMGGEN2_AGENT_DEFAULT_MAX_AUTO_VARIANTS,
      fileCfg.agentPlanner?.defaultMaxAutoVariants,
      4,
    ),
  },
  comfy: {
    defaultUrl: pickStr(env.IMGGEN2_COMFY_URL, fileCfg.comfy?.defaultUrl, "http://127.0.0.1:8188"),
    uploadTimeoutMs: pickPositiveInt(
      env.IMGGEN2_COMFY_UPLOAD_TIMEOUT_MS,
      fileCfg.comfy?.uploadTimeoutMs,
      30_000,
    ),
    maxUploadBytes: pickPositiveInt(
      env.IMGGEN2_COMFY_MAX_UPLOAD_BYTES,
      fileCfg.comfy?.maxUploadBytes,
      50 * 1024 * 1024,
    ),
    // Health probe. Short by design: a settings surface listing workflows
    // across two instances must not stall on the dead one.
    healthTimeoutMs: pickPositiveInt(
      env.IMGGEN2_COMFY_HEALTH_TIMEOUT_MS,
      fileCfg.comfy?.healthTimeoutMs,
      2_000,
    ),
    pollIntervalMs: pickPositiveInt(
      env.IMGGEN2_COMFY_POLL_INTERVAL_MS,
      fileCfg.comfy?.pollIntervalMs,
      1_000,
    ),
    // Whole-job ceiling including queue wait. Local GPU queues run long.
    generationTimeoutMs: pickPositiveInt(
      env.IMGGEN2_COMFY_GENERATION_TIMEOUT_MS,
      fileCfg.comfy?.generationTimeoutMs,
      1_800_000,
    ),
    maxDownloadBytes: pickPositiveInt(
      env.IMGGEN2_COMFY_MAX_DOWNLOAD_BYTES,
      fileCfg.comfy?.maxDownloadBytes,
      100 * 1024 * 1024,
    ),
  },
  dev: {
    viteDevMode: pickBool(env.VITE_IMGGEN2_DEV, fileCfg.dev?.viteDevMode, false),
  },
};

export default config;

// ── Backward-compatible flat re-exports (used by lib/inflight.js & earlier
//    call sites). Prefer `import { config } from "./config.js"` going forward.
export const PORT = config.server.port;
export const OAUTH_PORT = config.oauth.proxyPort;
export const OAUTH_URL = `http://127.0.0.1:${config.oauth.proxyPort}`;
export const CONFIG_DIR = config.storage.configDir;
export const CONFIG_FILE = config.storage.configFile;
export const ADVERTISE_FILE = config.storage.advertiseFile;
export const DB_FILE = config.storage.dbPath;
export const GENERATED_DIR = config.storage.generatedDir;
export const BODY_LIMIT = config.server.bodyLimit;
export const MAX_REF_B64_BYTES = config.limits.maxRefB64Bytes;
export const MAX_REFS = config.limits.maxRefCount;
export const MAX_GENERATED_IMAGES = config.limits.maxGeneratedImages;
export const MAX_N = config.limits.maxParallel;
export const INFLIGHT_TTL_MS = config.inflight.ttlMs;
export const INFLIGHT_REAP_MS = config.inflight.reapMs;
export const INFLIGHT_TERMINAL_TTL_MS = config.inflight.terminalTtlMs;
export const STYLE_SHEET_MAX_PREFIX = config.styleSheet.maxPrefix;
export const LOG_LEVEL = config.log.level;
export const NO_OAUTH_PROXY = !config.oauth.autoStart;
export const DEV_MODE = config.dev.viteDevMode;
