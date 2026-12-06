// tests/config.test.ts — verify config module loads defaults, honors env overrides,
// and exposes the shape promised by 0.09.12 PRD.

import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const CONFIG_JS = join(ROOT, "config.ts");
const CONFIG_URL = pathToFileURL(CONFIG_JS).href;

// Run a small node inline program with a custom env and capture JSON output so
// we can assert independent of whatever env the test host has set.
function loadConfig(env: any = {}) {
  const script = `
    import("${CONFIG_URL}").then((m) => {
      const c = m.config;
      // Serialize Set separately.
      process.stdout.write(JSON.stringify({
        server: c.server,
        limits: c.limits,
        history: c.history,
        oauth: { ...c.oauth, validModeration: [...c.oauth.validModeration] },
        imageModels: {
          ...c.imageModels,
          valid: [...c.imageModels.valid],
          unsupported: [...c.imageModels.unsupported],
        },
        apiProvider: c.apiProvider,
        grokProvider: c.grokProvider,
        styleSheet: c.styleSheet,
        storage: c.storage,
        ids: c.ids,
        inflight: c.inflight,
        trash: c.trash,
        log: c.log,
        features: c.features,
        comfy: c.comfy,
        presets: c.presets,
        legacy: { PORT: m.PORT, OAUTH_PORT: m.OAUTH_PORT, BODY_LIMIT: m.BODY_LIMIT, NO_OAUTH_PROXY: m.NO_OAUTH_PROXY },
      }));
    });
  `;
  const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    env: { ...process.env, ...env, NODE_ENV: env.NODE_ENV || "test" },
    encoding: "utf-8",
  });
  if (res.status !== 0) throw new Error(`config load failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test("config exposes default shape", () => {
  const c = loadConfig({
    IMGGEN2_PORT: "",
    PORT: "",
    IMGGEN2_OAUTH_PROXY_PORT: "",
    OAUTH_PORT: "",
    IMGGEN2_NO_OAUTH_PROXY: "",
    IMGGEN2_DEV: "",
    IMGGEN2_LOG_LEVEL: "",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-default",
  });
  assert.equal(c.server.port, 47333);
  assert.equal(c.server.host, "127.0.0.1");
  assert.equal(c.server.bodyLimit, "50mb");
  assert.equal(c.oauth.proxyPort, 10531);
  assert.equal(c.oauth.autoStart, true);
  assert.equal(c.oauth.generationTimeoutMs, 400000);
  assert.ok(c.oauth.researchSuffix.includes("If factual visual accuracy is required"));
  assert.ok(c.oauth.researchSuffix.includes("pass the user's prompt through"));
  assert.equal(c.limits.maxRefCount, 16, "the app-wide reference ceiling is the GPT lane's measured 16 (live matrix A40); lanes that take fewer keep their own limit");
  // A browser-encoded 4096x4096 PNG can pass the general 50mb body limit.
  assert.equal(c.limits.canvasVersionMaxBytes, 100 * 1024 * 1024);
  assert.equal(c.history.defaultPageSize, 50);
  assert.equal(c.history.maxPageCap, 500);
  assert.equal(c.ids.generatedHexBytes, 4);
  assert.equal(c.ids.nodeHexBytes, 5);
  // Raised so the TTL outlives the longest legal request: purgeStaleJobs() drops the job
  // row without aborting its worker, so a 10-minute TTL erased live Grok videos mid-flight.
  // devlog/_plan/260817_grok_video_planner_timeout/010_timeout_budgets.md
  assert.equal(c.inflight.ttlMs, 5400000);
  assert.equal(c.inflight.terminalTtlMs, 300000);
  assert.deepEqual(c.oauth.validModeration.sort(), ["auto", "low"]);
  assert.equal(c.imageModels.default, "gpt-6.2-sol");
  assert.equal(c.apiProvider.defaultImageModel, "gpt-6.2-sol");
  assert.equal(c.styleSheet.model, "gpt-6.2-sol");
  assert.equal(c.grokProvider.plannerModel, "grok-4.3");
  assert.equal(c.grokProvider.planner, false, "the Grok image planner is off by default");
  assert.equal(c.grokProvider.qualityHigh, "auto", "high is sent upstream as auto by default");
  assert.equal(c.grokProvider.defaultImageModel, "grok-imagine-image-2.0");
  assert.equal(c.grokProvider.defaultVideoModel, "grok-imagine-video-1.5");
  assert.deepEqual(c.imageModels.valid.sort(), ["gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol"]);
  assert.deepEqual(c.imageModels.unsupported, []);
  assert.deepEqual(Object.keys(c.features), ["preserveOutsideMask"]);
  assert.equal(c.comfy.defaultUrl, "http://127.0.0.1:8188");
  assert.equal(c.comfy.uploadTimeoutMs, 30000);
  assert.equal(c.comfy.maxUploadBytes, 50 * 1024 * 1024);
  assert.equal(c.log.level, "info");
});

test("a reference cap the user set in config.json or the environment is kept as given, the environment winning", () => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-ref-cap-"));
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ limits: { maxRefCount: 7 } }));
    const base = { IMGGEN2_MAX_REF_COUNT: "", IMGGEN2_CONFIG_DIR: dir };
    assert.equal(loadConfig(base).limits.maxRefCount, 7, "config.json");
    assert.equal(loadConfig({ ...base, IMGGEN2_MAX_REF_COUNT: "5" }).limits.maxRefCount, 5, "the environment beats the file");
    assert.equal(loadConfig({ ...base, IMGGEN2_MAX_REF_COUNT: "20" }).limits.maxRefCount, 20, "a higher value is kept too; the GPT lane is capped by its own 16 in the capability list");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("env overrides win", () => {
  const c = loadConfig({
    IMGGEN2_PORT: "4321",
    IMGGEN2_OAUTH_PROXY_PORT: "20000",
    IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS: "123456",
    IMGGEN2_MAX_REF_COUNT: "7",
    IMGGEN2_CANVAS_VERSION_MAX_BYTES: "123456789",
    IMGGEN2_NO_OAUTH_PROXY: "1",
    IMGGEN2_BODY_LIMIT: "10mb",
    IMGGEN2_GROK_PLANNER_MODEL: "grok-4.3",
    IMGGEN2_STYLE_MODEL: "gpt-5.4-mini",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-env",
  });
  assert.equal(c.server.port, 4321);
  assert.equal(c.oauth.proxyPort, 20000);
  assert.equal(c.oauth.generationTimeoutMs, 123456);
  assert.equal(c.limits.maxRefCount, 7);
  assert.equal(c.limits.canvasVersionMaxBytes, 123456789);
  for (const bad of ["0", "-5", "abc"]) {
    assert.equal(loadConfig({ IMGGEN2_CANVAS_VERSION_MAX_BYTES: bad, IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-env" }).limits.canvasVersionMaxBytes, 100 * 1024 * 1024, `"${bad}" falls back to the default`);
  }
  assert.equal(c.oauth.autoStart, false);
  assert.equal(c.server.bodyLimit, "10mb");
  assert.equal(c.grokProvider.plannerModel, "grok-4.3");
  assert.equal(c.styleSheet.model, "gpt-5.4-mini");
});

test("a saved pre-GPT-6 OAuth default maps onto its GPT-6 tier", () => {
  assert.equal(loadConfig({ IMGGEN2_IMAGE_MODEL_DEFAULT: "gpt-5.6-sol" }).imageModels.default, "gpt-6-sol");
  assert.equal(loadConfig({ IMGGEN2_IMAGE_MODEL_DEFAULT: "gpt-5.6-luna" }).imageModels.default, "gpt-6-luna");
  assert.equal(loadConfig({ IMGGEN2_IMAGE_MODEL_DEFAULT: "gpt-6-astra" }).imageModels.default, "gpt-6-astra");
});

test("comfy bridge config env overrides and invalid numeric fallbacks", () => {
  const explicit = loadConfig({
    IMGGEN2_COMFY_URL: "http://localhost:9999",
    IMGGEN2_COMFY_UPLOAD_TIMEOUT_MS: "1234",
    IMGGEN2_COMFY_MAX_UPLOAD_BYTES: "5678",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-comfy-explicit",
  });
  assert.equal(explicit.comfy.defaultUrl, "http://localhost:9999");
  assert.equal(explicit.comfy.uploadTimeoutMs, 1234);
  assert.equal(explicit.comfy.maxUploadBytes, 5678);

  const fallback = loadConfig({
    IMGGEN2_COMFY_UPLOAD_TIMEOUT_MS: "0",
    IMGGEN2_COMFY_MAX_UPLOAD_BYTES: "-1",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-comfy-fallback",
  });
  assert.equal(fallback.comfy.uploadTimeoutMs, 30000);
  assert.equal(fallback.comfy.maxUploadBytes, 50 * 1024 * 1024);
});

test("log level defaults show operational progress unless dev mode is enabled", () => {
  const normal = loadConfig({
    IMGGEN2_DEV: "",
    IMGGEN2_LOG_LEVEL: "",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-log-normal",
  });
  assert.equal(normal.log.level, "info");

  const dev = loadConfig({
    IMGGEN2_DEV: "1",
    IMGGEN2_LOG_LEVEL: "",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-log-dev",
  });
  assert.equal(dev.log.level, "debug");

  const explicit = loadConfig({
    IMGGEN2_DEV: "1",
    IMGGEN2_LOG_LEVEL: "error",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-log-explicit",
  });
  assert.equal(explicit.log.level, "error");
});

test("the hosted preset feed defaults to the Oracle host and can be turned off", () => {
  const dir = "/tmp/imggen2-test-preset-feed";
  assert.equal(loadConfig({ IMGGEN2_CONFIG_DIR: dir, IMGGEN2_PRESET_FEED_URL: "" }).presets.feedUrl, "https://heituz-feed.203.0.113.10.sslip.io/preset-feed/feed.json");
  assert.equal(loadConfig({ IMGGEN2_CONFIG_DIR: dir, IMGGEN2_PRESET_FEED_URL: "off" }).presets.feedUrl, "");
  assert.equal(loadConfig({ IMGGEN2_CONFIG_DIR: dir, IMGGEN2_PRESET_FEED_URL: " https://feed.example.com/feed.json " }).presets.feedUrl, "https://feed.example.com/feed.json");
});

test("legacy env alias: PORT falls back when IMGGEN2_PORT absent", () => {
  const c = loadConfig({
    IMGGEN2_PORT: "",
    PORT: "9876",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-legacy",
  });
  assert.equal(c.server.port, 9876);
  assert.equal(c.legacy.PORT, 9876);
});

test("legacy env alias: OAUTH_PORT falls back", () => {
  const c = loadConfig({
    IMGGEN2_OAUTH_PROXY_PORT: "",
    OAUTH_PORT: "11111",
    IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-legacy2",
  });
  assert.equal(c.oauth.proxyPort, 11111);
  assert.equal(c.legacy.OAUTH_PORT, 11111);
});

test("storage paths honor IMGGEN2_CONFIG_DIR", () => {
  const configDir = "/tmp/imggen2-custom-xyz";
  const c = loadConfig({ IMGGEN2_CONFIG_DIR: configDir });
  assert.equal(c.storage.configDir, configDir);
  assert.equal(c.storage.configFile, join(configDir, "config.json"));
  assert.ok(c.storage.dbPath.endsWith("sessions.db"));
  assert.equal(c.storage.generatedDir, join(configDir, "generated"));
  assert.equal(c.storage.trashDir, join(configDir, "generated", ".trash"));
});

test("default data locations are HeiTuz's own and do not follow any other app", () => {
  const home = "/tmp/imggen2-config-home";
  const c = loadConfig({
    HOME: home, USERPROFILE: home,
    IMGGEN2_CONFIG_DIR: "", IMGGEN2_GENERATED_DIR: "", IMGGEN2_DB_PATH: "",
  });
  const configDir = process.platform === "darwin" ? `${home}/Library/Application Support/HeiTuz` : `${home}/.heituz`;
  assert.equal(c.storage.configDir, configDir);
  assert.equal(c.storage.configFile, `${configDir}/config.json`);
  assert.equal(c.storage.generatedDir, `${home}/Documents/HeiTuz/Library`);
  for (const value of Object.values(c.storage)) {
    if (typeof value === "string") assert.doesNotMatch(value, new RegExp(["ima", "2"].join(""), "i"));
  }
});

test("an explicit config dir keeps generated images beneath it unless a library dir is given", () => {
  const c = loadConfig({ IMGGEN2_CONFIG_DIR: "/tmp/imggen2-config-explicit", IMGGEN2_GENERATED_DIR: "" });
  assert.equal(c.storage.generatedDir, "/tmp/imggen2-config-explicit/generated");
});

test("grokProvider.planner and grokProvider.qualityHigh read their own variables", () => {
  const dir = { IMGGEN2_CONFIG_DIR: "/tmp/imggen2-test-env" };
  assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_PLANNER: "1" }).grokProvider.planner, true);
  assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_PLANNER: "true" }).grokProvider.planner, true);
  assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_PLANNER: "0" }).grokProvider.planner, false);
  assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_QUALITY_HIGH: "high" }).grokProvider.qualityHigh, "high");
  assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_QUALITY_HIGH: " HIGH " }).grokProvider.qualityHigh, "high");
  for (const other of ["auto", "medium", "bogus"]) {
    assert.equal(loadConfig({ ...dir, IMGGEN2_GROK_QUALITY_HIGH: other }).grokProvider.qualityHigh, "auto", `"${other}" reads as auto`);
  }
});
