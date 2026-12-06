import { Menu, Tray, nativeImage } from "electron";
import { initialUpdateState, updatePending, trayUpdateItem, tooltipSuffix } from "./update-state.mjs";
import { describeLauncher } from "./takeover-prompt.mjs";
import { waitLabel, waitMenuItems } from "./tray-wait.mjs";
import { menuText } from "./menu-text.mjs";
import { createTrayOrNull } from "./tray-fallback.mjs";

function loadTrayIcon(iconPath, platform) {
  const img = nativeImage.createFromPath(iconPath);
  if (platform === "darwin") img.setTemplateImage(true);
  return img;
}

/**
 * Tray gestures by platform:
 *   Windows  left click toggles the status popup, double click opens the window, right click the menu.
 *   Linux    StatusNotifier hosts rarely deliver clicks, so the menu is the whole interaction and
 *            carries a "Show Status" entry for the popup.
 *   macOS    the menu opens on click (NSStatusItem), also with a "Show Status" entry.
 */
export class TrayController {
  constructor({ iconPath, updateIconPath, actions, platform = process.platform, locale = "en" }) {
    this.locale = locale;
    this.waiting = null;
    this.iconPath = iconPath;
    this.updateIconPath = updateIconPath ?? iconPath;
    this.actions = actions;
    this.platform = platform;
    this.tray = null;
    this.status = { state: "stopped", url: null, external: false };
    this.settings = {};
    this.updateState = initialUpdateState({ active: Boolean(actions.updaterActive), currentVersion: "" });
  }

  /** The tray, or null when it cannot be made (desktop/lib/tray-fallback.mjs): the app then runs without one. */
  create() {
    if (this.tray) return this.tray;
    this.tray = createTrayOrNull(() => {
      const tray = new Tray(loadTrayIcon(updatePending(this.updateState) ? this.updateIconPath : this.iconPath, this.platform));
      try {
        this.#wire(tray);
        return tray;
      } catch (error) {
        this.tray = null;
        tray.destroy();
        throw error;
      }
    });
    return this.tray;
  }

  get available() {
    return this.tray !== null;
  }

  #wire(tray) {
    tray.setToolTip("HeiTuz");
    if (this.platform === "win32") {
      tray.on("click", () => this.actions.toggleTrayPopup?.(this.bounds()));
      tray.on("double-click", () => {
        this.actions.hideTrayPopup?.();
        this.actions.openApp();
      });
    } else if (this.platform === "linux") {
      tray.on("click", () => this.actions.openApp());
    }
    this.tray = tray;
    this.render();
  }

  bounds() {
    try {
      return this.tray?.getBounds() ?? null;
    } catch {
      return null;
    }
  }

  update({ status, settings }) {
    if (status) this.status = status;
    if (settings) this.settings = settings;
    this.render();
  }

  /** `kind` (quit, update, restart) while a stop waits for a generation to finish; null otherwise. */
  setWaiting(kind) {
    this.waiting = kind || null;
    this.render();
  }

  currentLocale() {
    return typeof this.locale === "function" ? this.locale() : this.locale;
  }

  setUpdateState(state) {
    const changed = updatePending(this.updateState) !== updatePending(state);
    this.updateState = { ...state };
    if (this.tray && changed) {
      this.tray.setImage(loadTrayIcon(updatePending(state) ? this.updateIconPath : this.iconPath, this.platform));
    }
    this.render();
  }

  updateMenuItems() {
    const item = trayUpdateItem(this.updateState, this.currentLocale());
    const actionMap = {
      check: () => this.actions.checkForUpdates(),
      download: () => this.actions.downloadUpdate(),
      install: () => this.actions.installUpdate({ confirm: false }),
    };
    return [
      ...(item ? [{ label: item.label, enabled: item.enabled, click: actionMap[item.action] }] : []),
    ];
  }

  statusLine() {
    const { state, url, guest, lastError, stoppedBy } = this.status;
    const label = menuText(this.currentLocale()).tray;
    if (state === "running" && url) {
      const owner = guest ? ` (${describeLauncher(guest.launcher, guest.serviceManaged, this.currentLocale()).toLowerCase()})` : "";
      return `${label.running} · ${url.replace(/^https?:\/\//, "")}${owner}`;
    }
    if (state === "error" && lastError) return `${label.error}: ${lastError}`;
    if (state === "stopped" && stoppedBy === "cli") return label.stoppedCli;
    return label[state] ?? state;
  }

  menuTemplate() {
    const running = this.status.state === "running";
    const guest = this.status.ownership === "guest" ? this.status.guest : null;
    const m = menuText(this.currentLocale());
    const t = m.menu;
    return [
      ...waitMenuItems(this.currentLocale(), this.waiting, () => this.actions.cancelWait?.()),
      { label: this.statusLine(), enabled: false },
      // A blocked start says what to do about it (desktop/lib/startup-decision.mjs BLOCKED_HINTS).
      ...(this.status.state === "error" && this.status.hint ? [{ label: this.status.hint, enabled: false }] : []),
      { type: "separator" },
      { label: m.tray.showStatus, click: () => this.actions.showTrayPopup?.(this.bounds()) },
      // Always reachable: the window doubles as the recovery surface (loading page
      // shows Start/Restart and Open Server Log when the server is not running).
      { label: t.openApp, click: () => this.actions.openApp() },
      { label: t.openBrowser, click: () => this.actions.openInBrowser(), enabled: running },
      { label: t.openGenerated, click: () => this.actions.openGenerated() },
      { type: "separator" },
      { label: m.tray.startAtLogin, type: "checkbox", checked: Boolean(this.settings.openAtLogin), click: (item) => this.actions.setOpenAtLogin?.(item.checked) },
      { label: m.tray.useBundled, visible: Boolean(guest), enabled: Boolean(guest && !guest.takeoverBlocker), click: () => this.actions.useBundledServer?.() },
      { label: this.status.state === "stopped" ? t.startServer : t.restartServer, click: () => this.actions.restartServer(), enabled: !guest },
      { label: t.openLog, click: () => this.actions.openLogs() },
      { type: "separator" },
      ...this.updateMenuItems(),
      { label: t.settings, click: () => this.actions.openSettings() },
      { type: "separator" },
      { label: t.quit, click: () => this.actions.quit() },
    ];
  }

  render() {
    if (!this.tray) return;
    this.tray.setContextMenu(Menu.buildFromTemplate(this.menuTemplate()));
    const waiting = waitLabel(this.currentLocale(), this.waiting);
    this.tray.setToolTip(`HeiTuz — ${waiting ?? this.statusLine()}${tooltipSuffix(this.updateState, this.currentLocale())}`.slice(0, 127));
  }

  /** One-time Windows balloon explaining that closing the window keeps HeiTuz in the tray. */
  notifyStillRunning() {
    if (!this.tray || this.platform !== "win32") return;
    const { balloonTitle, balloonBody } = menuText(this.currentLocale()).tray;
    this.tray.displayBalloon({
      iconType: "info",
      title: balloonTitle,
      content: balloonBody,
    });
  }

  destroy() {
    this.tray?.destroy();
    this.tray = null;
  }
}
