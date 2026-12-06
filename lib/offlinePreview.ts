import { resolve } from "node:path";

export const OFFLINE_PREVIEW_MESSAGE = "Offline preview: providers disconnected; login and generation disabled.";
export function offlinePreviewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.IMGGEN2_OFFLINE_PREVIEW === "1";
}

// Never inherit credentials, custom remote origins, or storage overrides in preview. The one exception is the preset feed folder:
// it is only read (feed.json and thumbnails), so a preview can show a feed without owning one.
export function previewConfigEnvironment(env: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const directory = resolve(root, ".offline-preview-data");
  if (!env.IMGGEN2_CONFIG_DIR || resolve(env.IMGGEN2_CONFIG_DIR) !== directory) {
    throw new Error("Offline preview requires its own .offline-preview-data directory.");
  }
  return { IMGGEN2_CONFIG_DIR: directory, IMGGEN2_HOST: "127.0.0.1", IMGGEN2_PORT: env.IMGGEN2_PORT || "34333",
    IMGGEN2_STRICT_PORT: "1", IMGGEN2_DISABLE_UPDATE_CHECK: "1", IMGGEN2_NO_OAUTH_PROXY: "1",
    ...(env.IMGGEN2_PRESET_FEED_DIR ? { IMGGEN2_PRESET_FEED_DIR: env.IMGGEN2_PRESET_FEED_DIR } : {}) };
}

export function previewLocalRequestAllowed(method: string, path: string): boolean {
  if (path === "/api/assets") return method === "GET" || method === "POST";
  if (["/api/assets/folders", "/api/assets/tags"].includes(path)) return method === "GET";
  if (/^\/api\/assets\/a_[0-9A-HJKMNP-TV-Z]{26}$/.test(path)) return method === "GET";
  if (path === "/api/sessions") return ["GET", "POST"].includes(method);
  if (/^\/api\/sessions\/[^/]+$/.test(path)) return ["GET", "PATCH", "DELETE"].includes(method);
  if (/^\/api\/sessions\/[^/]+\/graph$/.test(path)) return method === "PUT";
  if (path === "/api/history") return method === "GET";
  if (["/api/history/import-local", "/api/history/favorite"].includes(path)) return method === "POST";
  // Canvas versions only write PNG + sidecar into the preview's own generated folder (routes/offlinePreview.ts checks that).
  if (path === "/api/canvas-versions") return method === "POST";
  if (/^\/api\/canvas-versions\/[^/]+$/.test(path)) return method === "PUT";
  if (/^\/api\/canvas-versions\/[^/]+\/annotation-bake$/.test(path)) return method === "PUT";
  if (/^\/api\/canvas-versions\/[^/]+\/revert-annotations$/.test(path)) return method === "POST";
  if (path === "/api/events") return method === "GET";
  if (path === "/api/presets/feed" || /^\/api\/presets\/feed\/thumb\/[^/]+$/.test(path)) return method === "GET";
  if (path === "/api/about/notices" || path === "/api/storage/status") return method === "GET";
  return false;
}
