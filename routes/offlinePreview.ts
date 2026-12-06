import type { Express } from "express";
import { registerMpwRoutes } from "./mpw.js";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { RuntimeContext } from "../lib/runtimeContext.js";
import { buildImggen2Capabilities } from "../lib/capabilities.js";
import { deriveProviderIds } from "../lib/providers/derive.js";
import { OFFLINE_PREVIEW_MESSAGE, previewLocalRequestAllowed } from "../lib/offlinePreview.js";
import { registerSessionRoutes } from "./sessions.js";
import { registerHistoryRoutes } from "./history.js";
import { registerImageImportRoutes } from "./imageImport.js";
import { registerEventsRoute } from "./events.js";
import { registerAssetsRoutes } from "./assets.js";
import { registerPresetFeedRoutes, resolvePresetFeedSource } from "./presetFeed.js";
import { registerAboutRoutes } from "./about.js";
import { registerStorageStatusRoute } from "./storage.js";
import { registerCanvasVersionRoutes } from "./canvasVersions.js";
import { APP_ID } from "../lib/appIdentity.js";

// 'wasm-unsafe-eval' lets the retouch detection worker compile its wasm runtime (MediaPipe). Without it Chrome refuses
// WebAssembly.instantiate under script-src 'self'. It does not allow eval() or inline script.
const PREVIEW_CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; font-src 'self' data:; media-src 'self' blob:; object-src 'none'; frame-src 'none'";

export function registerPreviewBanner(app: Express, ctx: RuntimeContext) {
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", PREVIEW_CSP);
    next();
  });
  app.get("/", async (_req, res) => {
    const html = await readFile(join(ctx.rootDir, "ui/dist/index.html"), "utf8");
    res.setHeader("Content-Security-Policy", PREVIEW_CSP);
    res.type("html").send(html.replace("<body>", `<body><div role="status" class="offline-preview-banner" style="position:fixed;bottom:8px;right:12px;z-index:10000;background:#25272b;color:white;padding:6px 10px;border-radius:6px;font:11px system-ui;pointer-events:none">생성 서비스가 연결되어 있지 않습니다.</div>`));
  });
}

function generatedDirInsidePreview(generatedDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!env.IMGGEN2_CONFIG_DIR) return false;
  const data = resolve(env.IMGGEN2_CONFIG_DIR);
  const generated = resolve(generatedDir);
  return generated === data || generated.startsWith(data + sep);
}

export function configureOfflinePreviewRoutes(app: Express, ctx: RuntimeContext) {
  registerMpwRoutes(app, ctx);
  const lanes = Object.fromEntries(deriveProviderIds().map(id => [id, {
    status: "disconnected" as const, reason: OFFLINE_PREVIEW_MESSAGE,
    defaults: {}, models: { image: [], video: [] },
  }]));
  const auth = { loggedIn: false, health: "not_logged_in", reason: "no_session", refreshable: false };
  app.get("/api/health", (_req, res) => res.json({ ok: true, app: APP_ID, offlinePreview: true, version: ctx.packageVersion, pid: process.pid, startedAt: ctx.startedAt, bootId: ctx.bootId, launcher: ctx.launcher, root: ctx.rootDir }));
  app.get("/api/oauth/status", (_req, res) => res.json({ status: "auth_required", offlinePreview: true,
    auth: { ...auth, provider: "gpt" }, grokAuth: { ...auth, provider: "grok" } }));
  app.get("/api/models", (_req, res) => res.json({ ok: true, lanes, offlinePreview: true }));
  app.get("/api/capabilities", (_req, res) => res.json({
    ...buildImggen2Capabilities({ appConfig: ctx.config, packageVersion: ctx.packageVersion, source: "server",
      lanes: Object.fromEntries(Object.keys(lanes).map(id => [id, { status: "disconnected", reason: OFFLINE_PREVIEW_MESSAGE, models: { image: 0, video: 0 } }])) }),
    offlinePreview: true,
  }));
  app.get("/api/providers", (_req, res) => res.json({ apiKey: false, oauth: false, apiKeyDisabled: true, offlinePreview: true }));
  app.get("/api/billing", (_req, res) => res.json({ providers: [], offlinePreview: true }));
  app.get("/api/inflight", (_req, res) => res.json({ jobs: [], offlinePreview: true }));
  app.use("/api", (req, res, next) => {
    if (previewLocalRequestAllowed(req.method, req.originalUrl.split("?")[0]!)) return next();
    res.status(503).json({ error: { code: "OFFLINE_PREVIEW", message: OFFLINE_PREVIEW_MESSAGE } });
  });
  // Only audited local storage routes are mounted. Provider/auth/update/MCP routes never register.
  registerEventsRoute(app, ctx);
  // The guard admits only the three local library reads; asset writes remain blocked.
  registerAssetsRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerHistoryRoutes(app, ctx);
  registerImageImportRoutes(app, ctx);
  // Canvas versions write into the generated folder, so they mount only while it sits inside the preview's own data folder.
  if (generatedDirInsidePreview(ctx.config.storage.generatedDir)) registerCanvasVersionRoutes(app, ctx);
  // The preset feed is two reads of a local folder (no provider, no write), so the preview serves it too.
  registerPresetFeedRoutes(app, ctx, resolvePresetFeedSource(ctx.config, { offline: true }));
  // Settings > About reads two local, read-only routes. Opening a folder stays unregistered and blocked.
  registerAboutRoutes(app, ctx);
  registerStorageStatusRoute(app, ctx);
}
