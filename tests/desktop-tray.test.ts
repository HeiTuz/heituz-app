import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { popupGeometry, trayAnchor, POPUP_WIDTH, POPUP_HEIGHT } from "../desktop/lib/tray-geometry.mjs";
import { createLoginItem, linuxAutostartEntry, linuxAutostartFile, LINUX_DESKTOP_ID } from "../desktop/lib/login-item.mjs";
import { parse as parseYaml } from "yaml";
import { collectTraySnapshot } from "../desktop/lib/tray-data.mjs";
import { trayIconName } from "../desktop/lib/icons.mjs";
import { runInNewContext } from "node:vm";
import { describeLauncher } from "../desktop/lib/takeover-prompt.mjs";
import { updatePending, trayUpdateItem, tooltipSuffix } from "../desktop/lib/update-state.mjs";
import { waitLabel, waitMenuItems } from "../desktop/lib/tray-wait.mjs";
import { menuText, fillText } from "../desktop/lib/menu-text.mjs";
import sharp from "sharp";
import { initialUpdateState, reduceUpdateState } from "../desktop/lib/update-state.mjs";
import { encodeIco, generateIcons } from "../desktop/scripts/make-icons.mjs";
import { createTrayOrNull } from "../desktop/lib/tray-fallback.mjs";

const fhd = { x: 0, y: 0, width: 1920, height: 1040 };

describe("tray popup geometry", () => {
  it("opens above a bottom taskbar tray icon, centered and clamped to the right edge", () => {
    const g = popupGeometry({ x: 1800, y: 1060 }, fhd);
    assert.equal(g.width, POPUP_WIDTH);
    assert.equal(g.height, POPUP_HEIGHT);
    assert.equal(g.x, 1920 - 8 - POPUP_WIDTH);
    assert.equal(g.y, 1040 - 8 - POPUP_HEIGHT);
  });

  it("opens below a top panel icon", () => {
    const g = popupGeometry({ x: 900, y: 12 }, { x: 0, y: 28, width: 1920, height: 1052 });
    assert.equal(g.x, 900 - POPUP_WIDTH / 2);
    assert.equal(g.y, 28 + 8);
  });

  it("stays inside a secondary display with negative origin and shrinks on tiny work areas", () => {
    const area = { x: -1280, y: 0, width: 1280, height: 400 };
    const g = popupGeometry({ x: -10, y: 390 }, area);
    assert.ok(g.x >= area.x + 8 && g.x + g.width <= area.x + area.width - 8);
    assert.equal(g.height, 400 - 16);
    assert.equal(g.y, 8);
  });

  it("falls back to the work area's bottom-right corner when the tray host reports no rect", () => {
    assert.deepEqual(trayAnchor({ x: 0, y: 0, width: 0, height: 0 }, fhd), { x: 1920, y: 1040 });
    assert.deepEqual(trayAnchor({ x: 10, y: 20, width: 20, height: 40 }, fhd), { x: 20, y: 40 });
  });
});

describe("login item", () => {
  it("writes and removes an XDG autostart entry on Linux, preferring $APPIMAGE", () => {
    const home = mkdtempSync(join(tmpdir(), "imggen2-autostart-"));
    const env = { XDG_CONFIG_HOME: home, APPIMAGE: "/opt/apps/HeiTuz 1.0.AppImage" };
    const item = createLoginItem({ app: {}, platform: "linux", env, execPath: "/tmp/.mount_x/HeiTuz" });
    const file = linuxAutostartFile(env);
    assert.equal(file, join(home, "autostart", "heituz-desktop.desktop"));
    assert.equal(item.isEnabled(), false);
    item.set(true);
    assert.equal(item.isEnabled(), true);
    assert.match(readFileSync(file, "utf8"), /^Exec="\/opt\/apps\/HeiTuz 1\.0\.AppImage" --autostart$/m);
    item.set(false);
    assert.equal(existsSync(file), false);
  });

  it("uses Electron login item settings on Windows and macOS", () => {
    const calls: unknown[] = [];
    let open = false;
    const app = {
      getLoginItemSettings: (q?: { args?: string[] }) => ({ openAtLogin: open && q?.args?.[0] === "--autostart" }),
      setLoginItemSettings: (s: { openAtLogin: boolean }) => { calls.push(s); open = s.openAtLogin; },
    };
    const item = createLoginItem({ app, platform: "win32" });
    item.set(true);
    item.set(true);
    assert.deepEqual(calls, [{ openAtLogin: true, args: ["--autostart"] }]);
    assert.equal(item.isEnabled(), true);
  });

  it("passes openAsHidden through on macOS only", () => {
    const calls: unknown[] = [];
    let state = { openAtLogin: false, openAsHidden: false };
    const app = {
      getLoginItemSettings: () => state,
      setLoginItemSettings: (s: { openAtLogin: boolean; openAsHidden: boolean }) => { calls.push(s); state = s; },
    };
    const item = createLoginItem({ app, platform: "darwin" });
    item.set(true, { hidden: true });
    item.set(true, { hidden: true });
    item.set(true, { hidden: false });
    assert.deepEqual(calls, [{ openAtLogin: true, openAsHidden: true }, { openAtLogin: true, openAsHidden: false }]);
  });

  it("names the entry and its icon after the Linux package's executable and desktop name", () => {
    const builder = parseYaml(readFileSync(new URL("../desktop/electron-builder.yml", import.meta.url), "utf8")) as Record<string, any>;
    assert.equal(builder.linux.executableName, LINUX_DESKTOP_ID);
    assert.equal(builder.extraMetadata.desktopName, `${LINUX_DESKTOP_ID}.desktop`);
    assert.match(linuxAutostartEntry("/usr/bin/heituz-desktop"), new RegExp(`^Icon=${LINUX_DESKTOP_ID}$`, "m"));
  });

  it("leaves plain exec paths unquoted", () => {
    assert.match(linuxAutostartEntry("/usr/bin/imggen2"), /^Exec=\/usr\/bin\/imggen2 --autostart$/m);
  });
});

describe("tray snapshot", () => {
  it("returns only status when the server is not running", async () => {
    const snap = await collectTraySnapshot({ status: { state: "starting", url: null }, fetchImpl: () => { throw new Error("no fetch"); } });
    assert.deepEqual(snap.jobs, []);
    assert.deepEqual(snap.recent, []);
  });

  it("maps inflight jobs and recent history to absolute loopback URLs", async () => {
    const base = "http://127.0.0.1:47333";
    const fetchImpl = async (url: string) => ({
      ok: true,
      json: async () => url.includes("/api/inflight")
        ? { jobs: [{ requestId: "r1", kind: "classic", prompt: "cat", phase: "streaming", startedAt: 5 }] }
        : { items: [{ filename: "a.png", url: "/generated/a.png", thumb: "/generated/.thumbs/a.jpg", createdAt: 1 }, { filename: "b.mp4", url: "/generated/b.mp4" }] },
    });
    const snap = await collectTraySnapshot({ status: { state: "running", url: base }, fetchImpl });
    assert.equal(snap.jobs[0].phase, "streaming");
    assert.equal(snap.recent[0].thumb, `${base}/generated/.thumbs/a.jpg`);
    assert.equal(snap.recent[1].isVideo, true);
    assert.equal(snap.error, null);
  });
});

describe("platform tray icons", () => {
  it("uses ICO on Windows, PNG on Linux and the template image on macOS", () => {
    assert.equal(trayIconName("win32"), "tray.ico");
    assert.equal(trayIconName("win32", { update: true }), "tray-update.ico");
    assert.equal(trayIconName("linux", { update: true }), "tray-update.png");
    assert.equal(trayIconName("darwin"), "trayTemplate.png");
    assert.equal(trayIconName("darwin", { update: true }), "trayUpdateTemplate.png");
  });

  it("encodes a PNG-framed ICO directory", () => {
    const png = Buffer.from([1, 2, 3]);
    const ico = encodeIco([{ size: 16, png }, { size: 256, png }]);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 2);
    assert.equal(ico.readUInt8(6), 16);
    assert.equal(ico.readUInt8(22), 0);
    assert.equal(ico.readUInt32LE(6 + 12), 6 + 32);
    assert.equal(ico.length, 6 + 32 + 6);
  });
});


it("generates update templates with opaque black dots and a transparent clearance ring", async () => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-update-icons-"));
  try {
    await generateIcons(dir);
    for (const [name, size] of [["trayUpdateTemplate.png", 22], ["trayUpdateTemplate@2x.png", 44]] as const) {
      const file = join(dir, name);
      assert.equal(existsSync(file), true);
      const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, size);
      assert.equal(info.height, size);
      const r = size === 22 ? 4 : 8;
      const cx = size - r - 1;
      const cy = r + 1;
      const pixel = (x: number, y: number) => [...data.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
      assert.deepEqual(pixel(cx, cy), [0, 0, 0, 255]);
      assert.equal(pixel(cx - r - 1, cy + (size === 22 ? 2 : 0))[3], 0, `${name}: transparent gap`);
      // The 1px ring at 22px has antialiased edges; 44px has a fully clear interior.
      assert.ok(pixel(cx - r - 1, cy)[3] <= 16, `${name}: clearing circle separates glyph from dot`);
      assert.ok(data.some((value, i) => i % 4 === 3 && value === 255 && Math.floor(i / 4) % size < cx - r - 2), `${name}: glyph preserved`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** `failTray` makes the next trays fail the way a session without a tray host can: on construction, or while being wired. */
const failTray = { construct: false, menu: false };
class FakeTray {
  images: unknown[] = [];
  tooltip = "";
  menu: unknown = null;
  destroyed = false;
  constructor(public image: unknown) { if (failTray.construct) throw new Error("no tray host"); }
  setToolTip(text: string) { this.tooltip = text; }
  setContextMenu(menu: unknown) { if (failTray.menu) throw new Error("menu refused"); this.menu = menu; }
  on() {}
  setImage(image: unknown) { this.images.push(image); }
  destroy() { this.destroyed = true; }
}
const trayWarnings: string[] = [];
const { TrayController } = runInNewContext(
  readFileSync("desktop/lib/tray.mjs", "utf8").replace(/^import .*;$/gm, "").replace("export class", "class") + "; ({ TrayController })",
  {
    process, describeLauncher, initialUpdateState, updatePending, trayUpdateItem, tooltipSuffix, waitLabel, waitMenuItems, menuText, fillText,
    createTrayOrNull: (build: () => unknown) => createTrayOrNull(build, { warn: (line: string) => trayWarnings.push(line) }),
    Tray: FakeTray, Menu: { buildFromTemplate: (template: unknown) => template },
    nativeImage: { createFromPath: (path: string) => ({ path, template: false, setTemplateImage(value: boolean) { this.template = value; } }) },
  },
);

describe("a tray that cannot be made (Linux stage 3 (a))", () => {
  for (const mode of ["construct", "menu"] as const) {
    it(`leaves the app running without a tray when ${mode === "construct" ? "the tray" : "its menu"} fails`, () => {
      failTray[mode] = true;
      try {
        const tray = new TrayController({ iconPath: "i", actions: { openApp() {} }, platform: "linux", locale: "en" });
        assert.equal(tray.create(), null);
        assert.equal(tray.available, false);
        assert.match(trayWarnings.at(-1)!, /tray unavailable/);
        assert.doesNotThrow(() => {
          tray.update({ status: { state: "running", url: "http://127.0.0.1:47333" }, settings: {} });
          tray.setWaiting("quit");
          tray.setUpdateState(initialUpdateState({ active: true, currentVersion: "1.0.0" }));
          tray.notifyStillRunning();
          tray.destroy();
        });
      } finally {
        failTray[mode] = false;
      }
    });
  }

  it("reports a tray that was made", () => {
    const tray = new TrayController({ iconPath: "i", actions: { openApp() {} }, platform: "linux", locale: "en" });
    const made = tray.create() as FakeTray;
    assert.ok(made instanceof FakeTray && made.menu);
    assert.equal(tray.available, true);
    assert.equal(tray.create(), made, "made once");
  });
});

it("shows a blocked start's hint under the status line, and only for an error (Linux stage 3 (g))", () => {
  const tray = new TrayController({ iconPath: "i", actions: { openApp() {} }, platform: "linux", locale: "en" });
  tray.status = { state: "error", url: null, lastError: "a server answered that does not identify itself as HeiTuz", hint: "HINT LINE" } as never;
  const labels = (tray.menuTemplate() as Array<{ label?: string; enabled?: boolean }>).map((item) => item.label);
  assert.equal(labels.indexOf("HINT LINE"), labels.indexOf(tray.statusLine()) + 1);
  tray.status = { state: "running", url: "http://127.0.0.1:1", hint: "HINT LINE" } as never;
  assert.ok(!(tray.menuTemplate() as Array<{ label?: string }>).some((item) => item.label === "HINT LINE"));
});

it("keeps Open HeiTuz enabled even when the server is stopped or in error", () => {
  const tray = new TrayController({ iconPath: "i", updateIconPath: "u", actions: { openApp() {} }, platform: "win32" });
  for (const state of ["stopped", "error", "starting", "running"]) {
    tray.status = { state, url: null } as never;
    const open = tray.menuTemplate().find((item: { label?: string }) => item.label === "Open HeiTuz");
    assert.ok(open, `no Open HeiTuz item for state ${state}`);
    assert.notEqual(open.enabled, false, `Open HeiTuz must stay enabled in state ${state}`);
  }
});

it("swaps pending icons on every platform and keeps native actions without release notes after notice claim", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const calls: unknown[] = [];
    const actions = {
      updaterActive: true, checkForUpdates: () => calls.push("check"), downloadUpdate: () => calls.push("download"),
      installUpdate: (options: unknown) => calls.push(options),
    };
    const tray = new TrayController({ iconPath: "normal", updateIconPath: "update", actions, platform });
    const native = tray.create() as FakeTray;
    const state = initialUpdateState({ active: true, currentVersion: "3.16.1" });
    tray.setUpdateState(state);
    tray.updateMenuItems()[0].click();
    const available = reduceUpdateState(state, { type: "available", version: "3.17.0" });
    tray.setUpdateState(available);
    tray.updateMenuItems()[0].click();
    assert.equal(native.images.length, 1);
    assert.equal((native.images[0] as { path: string }).path, "update");
    assert.equal((native.images[0] as { template: boolean }).template, platform === "darwin");
    assert.match(native.tooltip, /Update v3.17.0 available/);
    tray.setUpdateState(reduceUpdateState(available, { type: "downloaded", version: "3.17.0" }));
    assert.equal(native.images.length, 1);
    assert.match(native.tooltip, /Update v3.17.0 ready/);
    tray.updateMenuItems()[0].click();
    tray.setUpdateState({ ...state, updatedTo: "3.17.0" });
    assert.equal(tray.updateMenuItems().length, 1);
    tray.setUpdateState(state);
    assert.equal(tray.updateMenuItems().length, 1);
    assert.equal(JSON.stringify(calls), JSON.stringify(["check", "download", { confirm: false }]));
    assert.equal(native.images.length, 2);
  }
});

it("routes updated notification clicks to the active updater and omits clicks otherwise", () => {
  const match = readFileSync("desktop/main.mjs", "utf8").match(/function showUpdatedNotification\(version, actions\) \{[\s\S]*?\n\}/);
  assert.ok(match);
  const source = match[0];
  for (const updaterActive of [true, false]) {
    const handlers = new Map<string, () => void>();
    let checks = 0;
    let shown = 0;
    class Notification {
      static isSupported() { return true; }
      on(event: string, handler: () => void) { handlers.set(event, handler); }
      show() { shown += 1; }
    }
    const notify = runInNewContext(`${source}; showUpdatedNotification`, { Notification });
    notify("3.17.0", { updaterActive, checkForUpdates: () => { checks += 1; } });
    assert.equal(shown, 1);
    assert.equal(handlers.has("click"), updaterActive);
    handlers.get("click")?.();
    assert.equal(checks, updaterActive ? 1 : 0);
  }
});

it("shows the waiting status first, in the tooltip and with a cancel item, and clears it when the wait ends", () => {
  const calls: string[] = [];
  const tray = new TrayController({ iconPath: "i", actions: { cancelWait: () => calls.push("cancel") }, platform: "darwin", locale: "ko-KR" });
  const native = tray.create() as FakeTray;
  tray.status = { state: "running", url: "http://127.0.0.1:1" } as never;
  assert.equal(tray.menuTemplate()[0].label, "서버 실행 중 · 127.0.0.1:1");

  tray.setWaiting("quit");
  const [status, cancel] = tray.menuTemplate();
  assert.deepEqual([status.label, status.enabled, cancel.label], ["생성이 끝나면 종료합니다", false, "대기 취소"]);
  cancel.click();
  assert.deepEqual(calls, ["cancel"]);
  assert.match(native.tooltip, /생성이 끝나면 종료합니다/);

  tray.setWaiting(null);
  assert.equal(tray.menuTemplate()[0].label, "서버 실행 중 · 127.0.0.1:1");
  assert.doesNotMatch(native.tooltip, /생성이/);
});

it("tolerates waiting changes before the tray exists and a missing cancel action", () => {
  const tray = new TrayController({ iconPath: "i", actions: {}, platform: "linux" });
  tray.setWaiting("update");
  tray.menuTemplate()[1].click();
  assert.equal(tray.tray, null);
});
