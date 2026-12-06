import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { offlinePreviewEnabled, previewConfigEnvironment, previewLocalRequestAllowed } from "../lib/offlinePreview.js";
import { previewDesktopSettings, previewUrlAllowed } from "../desktop/lib/offline-preview.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("preview isolates config and drops fake keys/storage overrides", () => {
  const env = { IMGGEN2_CONFIG_DIR: resolve(root, ".offline-preview-data"), OPENAI_API_KEY: "fake", IMGGEN2_DB_PATH: "/fake/old-db" };
  assert.equal(offlinePreviewEnabled({ IMGGEN2_OFFLINE_PREVIEW: "1" }), true);
  assert.equal(offlinePreviewEnabled({}), false);
  const output = previewConfigEnvironment(env, root);
  assert.equal(output.OPENAI_API_KEY, undefined);
  assert.equal(output.IMGGEN2_DB_PATH, undefined);
  assert.equal(output.IMGGEN2_HOST, "127.0.0.1");
  assert.throws(() => previewConfigEnvironment({ IMGGEN2_CONFIG_DIR: "/fake/existing-data" }, root));
});

test("only local session/graph/library operations are admitted", () => {
  assert.equal(previewLocalRequestAllowed("POST", "/api/sessions"), true);
  assert.equal(previewLocalRequestAllowed("PUT", "/api/sessions/fake/graph"), true);
  assert.equal(previewLocalRequestAllowed("GET", "/api/history"), true);
  for (const path of ["/api/assets", "/api/assets/folders", "/api/assets/tags"]) {
    assert.equal(previewLocalRequestAllowed("GET", path), true);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(previewLocalRequestAllowed(method, path), method === "POST" && path === "/api/assets");
  }
  for (const path of ["/api/assets/fake", "/api/assets/derived", "/api/assets/fake/test-sheet", "/api/assets/all"]) {
    assert.equal(previewLocalRequestAllowed("GET", path), false);
    assert.equal(previewLocalRequestAllowed("POST", path), false);
  }
  for (const path of ["/api/about/notices", "/api/storage/status"]) {
    assert.equal(previewLocalRequestAllowed("GET", path), true, path);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(previewLocalRequestAllowed(method, path), false, path);
  }
  assert.equal(previewLocalRequestAllowed("POST", "/api/storage/open-generated-dir"), false);
  // Retouch apply saves a canvas version, and annotation bake records/reverts on it: local writes only, exact method per route.
  assert.equal(previewLocalRequestAllowed("POST", "/api/canvas-versions"), true);
  assert.equal(previewLocalRequestAllowed("PUT", "/api/canvas-versions/canvas-a.png"), true);
  assert.equal(previewLocalRequestAllowed("PUT", "/api/canvas-versions/canvas-a.png/annotation-bake"), true);
  assert.equal(previewLocalRequestAllowed("POST", "/api/canvas-versions/canvas-a.png/revert-annotations"), true);
  for (const [method, path] of [["GET", "/api/canvas-versions"], ["PUT", "/api/canvas-versions"], ["DELETE", "/api/canvas-versions/canvas-a.png"],
    ["POST", "/api/canvas-versions/canvas-a.png"], ["POST", "/api/canvas-versions/canvas-a.png/annotation-bake"], ["PUT", "/api/canvas-versions/canvas-a.png/revert-annotations"],
    ["PUT", "/api/canvas-versions/a/b/annotation-bake"], ["POST", "/api/canvas-versions/canvas-a.png/other"]]) {
    assert.equal(previewLocalRequestAllowed(method, path), false, `${method} ${path}`);
  }
  assert.equal(previewLocalRequestAllowed("GET", "/api/storage/open-generated-dir"), false);
  for (const path of ["/api/generate", "/api/edit", "/api/nodes/generate", "/api/auth/login", "/api/sessions/fake/style-sheet/extract", "/api/keys", "/api/update", "/api/unrecognized-provider"]) {
    assert.equal(previewLocalRequestAllowed("POST", path), false, path);
  }
});

test("desktop disables updates/login and permits only the preview loopback origin", () => {
  const settings = previewDesktopSettings(root, "/fake/node");
  assert.equal(settings.autoUpdate, false);
  assert.equal(settings.openAtLogin, false);
  assert.equal(settings.port, 34333);
  assert.equal(previewUrlAllowed("http://127.0.0.1:34333/api/history"), true);
  for (const url of ["https://chatgpt.com", "https://registry.npmjs.org", "http://127.0.0.1:47333", "http://localhost:34333", "http://evil.example:34333"]) assert.equal(previewUrlAllowed(url), false);
});

test("fake preview boot/status/catalog neither reads credentials nor starts requests/processes", async () => {
  process.env.IMGGEN2_OFFLINE_PREVIEW = "1";
  process.env.IMGGEN2_CONFIG_DIR = resolve(root, ".offline-preview-data");
  process.env.OPENAI_API_KEY = "fake-key-must-not-be-used";
  const saved = { read: fs.readFileSync, fetch: globalThis.fetch, spawn: childProcess.spawn, exec: childProcess.execFileSync };
  let prohibited = 0;
  fs.readFileSync = function (path, ...args) {
    if (/(?:\.codex|\.progrok|\.chatgpt-local|auth\.json|config\.json|credentials\.json)/.test(String(path).replace(process.cwd(), ""))) {
      prohibited++; throw new Error("Credential/config read prohibited in fake preview");
    }
    return saved.read.call(this, path, ...args);
  };
  globalThis.fetch = () => { prohibited++; throw new Error("No external requests in fake preview"); };
  childProcess.spawn = childProcess.execFileSync = () => { prohibited++; throw new Error("No subprocess in fake preview"); };
  syncBuiltinESMExports();
  try {
    const { createRuntimeContext } = await import("../server.js");
    const ctx = await createRuntimeContext();
    const { MpwService } = await import("../lib/mpw/service.js");
    let enhancementCalls = 0;
    const mpwService = new MpwService({ codex: { async enhance() { enhancementCalls++; return { finalPrompt: "Fake final" }; } } });
    const injected = await createRuntimeContext({ mpwService });
    assert.equal(injected.mpwService, mpwService);
    const { registerMpwRoutes } = await import("../routes/mpw.js");
    const mpwPosts = new Map();
    registerMpwRoutes({ get() {}, post(path, handler) { mpwPosts.set(path, handler); } }, injected);
    let mpwStatus;
    await mpwPosts.get("/api/mpw/prepare")({}, { status(value) { mpwStatus = value; return this; }, json() {} });
    assert.equal(mpwStatus, 503);
    assert.equal(enhancementCalls, 0);
    assert.equal(ctx.openai, null);
    assert.equal(ctx.oauthReadyState, "disabled");
    assert.equal(ctx.hasApiKey, false);
    assert.equal(ctx.apiKey, undefined);
    assert.equal(ctx.hasVertexKey, false);
    const { configureOfflinePreviewRoutes } = await import("../routes/offlinePreview.js");
    const gets = new Map(); const posts = new Set(); const puts = new Set(); let guard;
    const app = { get(path, handler) { gets.set(path, handler); }, post(path) { posts.add(path); }, put(path) { puts.add(path); }, patch() {}, delete() {}, use(_path, handler) { guard = handler; } };
    configureOfflinePreviewRoutes(app, ctx);
    for (const path of ["/api/assets", "/api/assets/folders", "/api/assets/tags"]) {
      assert.equal(typeof gets.get(path), "function", path);
      let admitted = false;
      guard({ method: "GET", originalUrl: `${path}?limit=500` }, { status() { assert.fail("local library read blocked"); } }, () => { admitted = true; });
      assert.equal(admitted, true);
    }
    for (const path of ["/api/oauth/status", "/api/models", "/api/capabilities", "/api/billing"]) {
      let body;
      gets.get(path)({}, { json(value) { body = value; } });
      assert.equal(body.offlinePreview, true);
      if (path === "/api/oauth/status") assert.equal(body.auth.loggedIn, false);
      if (body.lanes) for (const lane of Object.values(body.lanes)) assert.equal(lane.status, "disconnected");
    }
    for (const path of ["/api/about/notices", "/api/storage/status"]) assert.equal(typeof gets.get(path), "function", path);
    assert.equal(posts.has("/api/storage/open-generated-dir"), false);
    // The preview's generated folder lives inside .offline-preview-data, so the canvas version routes are mounted; nothing else is.
    assert.equal(resolve(ctx.config.storage.generatedDir).startsWith(resolve(root, ".offline-preview-data")), true);
    assert.equal(posts.has("/api/canvas-versions"), true);
    assert.equal(puts.has("/api/canvas-versions/:filename"), true);
    let status, payload;
    guard({ method: "POST", originalUrl: "/api/generate" }, { status(value) { status = value; return this; }, json(value) { payload = value; } }, () => assert.fail("generation admitted"));
    assert.equal(status, 503); assert.equal(payload.error.code, "OFFLINE_PREVIEW");
    assert.equal(prohibited, 0);
  } finally {
    fs.readFileSync = saved.read; globalThis.fetch = saved.fetch;
    childProcess.spawn = saved.spawn; childProcess.execFileSync = saved.exec;
    syncBuiltinESMExports();
    delete process.env.OPENAI_API_KEY;
  }
});

test('KIE desktop verification ignores non-owned roots and non-KIE preview modes', async () => {
  const { installPreviewKieVerification } = await import('../desktop/lib/preview-kie-verification.mjs');
  const prior = process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
  let accesses = 0;
  const window = new Proxy({}, { get() { accesses++; throw new Error('Non-owned window must not be accessed'); } });
  try {
    delete process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
    installPreviewKieVerification({}, window, '/tmp/imggen2-electron-restart-owned/app');
    for (const mode of ['kie-options', 'kie-background']) {
      process.env.IMGGEN2_PREVIEW_VERIFY_RESTART = mode;
      installPreviewKieVerification({}, window, process.cwd());
      installPreviewKieVerification({}, window, '/tmp/unrelated/app');
    }
    assert.equal(accesses, 0);
  } finally {
    if (prior === undefined) delete process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
    else process.env.IMGGEN2_PREVIEW_VERIFY_RESTART = prior;
  }
});

test('KIE recovery window hook ignores other modes, non-owned roots, and missing markers', async () => {
  const { installPreviewKieRecoveryVerification } = await import('../desktop/lib/preview-kie-recovery-verification.mjs');
  const prior = process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
  let accesses = 0;
  const window = new Proxy({}, { get() { accesses++; throw Error('Unrelated window must remain untouched'); } });
  try {
    process.env.IMGGEN2_PREVIEW_VERIFY_RESTART = 'kie-options';
    installPreviewKieRecoveryVerification({}, window, '/tmp/imggen2-electron-restart-owned/app');
    process.env.IMGGEN2_PREVIEW_VERIFY_RESTART = 'kie-recovery-reopen';
    for (const root of [process.cwd(), '/tmp/unrelated/app', '/tmp/imggen2-electron-restart-no-marker/app']) {
      installPreviewKieRecoveryVerification({}, window, root);
    }
    assert.equal(accesses, 0);
  } finally {
    if (prior === undefined) delete process.env.IMGGEN2_PREVIEW_VERIFY_RESTART;
    else process.env.IMGGEN2_PREVIEW_VERIFY_RESTART = prior;
  }
});
