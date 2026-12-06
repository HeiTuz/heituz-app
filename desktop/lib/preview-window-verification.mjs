import { installPreviewKieRecoveryVerification } from "./preview-kie-recovery-verification.mjs";
import { installPreviewKieVerification } from './preview-kie-verification.mjs';
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installPreviewRestartVerification } from "./preview-restart-verification.mjs";

const TITLE = "HeiTuz Development · Offline Preview";
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function showRoute(contents, hash, selector) {
  await contents.executeJavaScript(`{
    const close = document.querySelector('.settings-close');
    if (${JSON.stringify(hash)} !== 'settings' && close) close.click();
    location.hash = ${JSON.stringify(hash)};
  }`);
  for (let i = 0; i < 80; i++) {
    if (await contents.executeJavaScript(`{ const el = document.querySelector(${JSON.stringify(selector)}); !!el && el.getBoundingClientRect().width > 0; }`)) {
      await contents.executeJavaScript("document.fonts.ready.then(() => true)");
      if (hash === 'settings') await contents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).closest('.settings-row').scrollIntoView({block:'center'})`);
      await pause(600);
      return;
    }
    await pause(100);
  }
  throw new Error(`Preview route failed: ${hash}`);
}

async function captureRoutes(app, win, rootDir) {
  const output = join(rootDir, "output", "electron-preview");
  await mkdir(output, { recursive: true });
  const routes = [["home", ".home-start"], ["settings", "input[aria-label='향상 기본 모델']"], ["create", ".composer__tool[aria-pressed]"]];
  const report = { pid: process.pid, rendererPid: win.webContents.getOSProcessId(), title: TITLE,
    root: rootDir, userData: app.getPath("userData"), visible: win.isVisible(), electron: process.versions.electron, routes: [] };
  for (const [hash, selector] of routes) {
    await showRoute(win.webContents, hash, selector);
    const view = await win.webContents.executeJavaScript(`({url: location.href,
      presets: document.querySelectorAll('.home-preset').length,
      mpwToggle: [...document.querySelectorAll('button')].some(b => b.textContent.includes('MPW')),
      modelSetting: !!document.querySelector("input[aria-label='향상 기본 모델']")})`);
    const capture = await win.webContents.capturePage();
    const filename = `electron-${hash}.png`;
    await writeFile(join(output, filename), capture.toPNG());
    report.routes.push({ ...view, filename, width: capture.getSize().width, height: capture.getSize().height });
  }
  await showRoute(win.webContents, "home", ".home-start");
  win.setTitle(TITLE); win.show(); win.focus();
  report.finalUrl = win.webContents.getURL(); report.finalTitle = win.getTitle();
  await writeFile(join(output, "window-verification.json"), JSON.stringify(report, null, 2));
  console.log("[offline-preview] Electron window verification saved.");
}

// Only this owned development profile is inspected. No OS capture permissions,
// remote debugging port, user input, credentials, or installed apps are accessed.
export function installPreviewWindowVerification(app, rootDir) {
  app.on("browser-window-created", (_event, win) => {
    win.setTitle(TITLE);
    win.on("page-title-updated", event => { event.preventDefault(); win.setTitle(TITLE); });
    let captured = false;
    win.webContents.on("did-finish-load", () => {
      if (!captured && process.env.IMGGEN2_PREVIEW_VERIFY_RESTART && win.webContents.getURL().startsWith("http://127.0.0.1:34333")) {
        captured = true;
        if (process.env.IMGGEN2_PREVIEW_VERIFY_RESTART.startsWith("kie-recovery-")) installPreviewKieRecoveryVerification(app, win, rootDir);
        else if (["kie-options", "kie-background"].includes(process.env.IMGGEN2_PREVIEW_VERIFY_RESTART)) installPreviewKieVerification(app, win, rootDir);
        else installPreviewRestartVerification(app, win, rootDir);
        return;
      }
      if (captured || process.env.IMGGEN2_PREVIEW_VERIFY_WINDOW !== "1" || !win.webContents.getURL().startsWith("http://127.0.0.1:34333")) return;
      captured = true;
      void captureRoutes(app, win, rootDir).catch(() => console.error("[offline-preview] Window verification did not complete."));
    });
  });
}
