import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const PREVIEW_PORT = 34333;
export function previewUrlAllowed(value) {
  try {
    const url = new URL(value);
    return ["file:", "data:", "blob:"].includes(url.protocol)
      || (["http:", "ws:"].includes(url.protocol) && url.hostname === "127.0.0.1" && url.port === String(PREVIEW_PORT));
  } catch { return false; }
}

export function previewDesktopSettings(rootDir, nodeBinary) {
  if (!nodeBinary) throw new Error("Offline preview requires IMGGEN2_PREVIEW_NODE.");
  return { port: PREVIEW_PORT, configDir: join(rootDir, ".offline-preview-data"), nodeBinary,
    autoUpdate: false, openAtLogin: false, startHidden: false, existingServer: "ask" };
}

export function isolatePreviewDesktop(app, rootDir) {
  const directory = join(rootDir, ".offline-preview-desktop");
  mkdirSync(join(directory, "logs"), { recursive: true, mode: 0o700 });
  app.setName("HeiTuz Offline Preview");
  app.setPath("userData", directory);
  app.setPath("logs", join(directory, "logs"));
  app.commandLine.appendSwitch("disable-background-networking");
}
