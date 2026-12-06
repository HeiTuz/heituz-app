import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { RESTART_ARM_TTL_MS, SETTINGS_REQUEST_CHANNEL, SETTINGS_REQUEST_TTL_MS, createInAppSettings } from "../desktop/lib/inapp-settings.mjs";
import { SettingsStore } from "../desktop/lib/settings.mjs";
import { RESTART_KEYS } from "../desktop/lib/settings-pending.mjs";
import { createServedConfirm, servedConfirmText } from "../desktop/lib/served-confirm.mjs";
import { isLocalServerUrl } from "../desktop/lib/window-open.mjs";

/** Settings > Desktop app (B6): the native settings window's items inside the app window, and who may reach them. */
const SERVER = "http://127.0.0.1:47333";
const read = (path: string) => readFileSync(path, "utf8");

/** What `desktop/preload.cjs` puts on `window.imggen2Desktop` for a page at `protocol` and `hostname`. */
function exposedAt(protocol: string, hostname = "127.0.0.1"): string[] {
  let api: Record<string, unknown> | null = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name: string, value: Record<string, unknown>) => { api = value; } },
    ipcRenderer: { invoke: () => undefined, on: () => undefined, removeListener: () => undefined },
  };
  runInNewContext(read("desktop/preload.cjs"), {
    require: () => electron, window: { location: { protocol, hostname } }, process: { platform: "darwin", argv: [] }, JSON, decodeURIComponent,
  });
  assert.ok(api, `the preload exposes a bridge for ${protocol}`);
  return Object.keys(api!).sort();
}

const APP_SETTINGS_KEYS = [
  "claimSettingsRequest", "copyPhoneValue", "getInfo", "getPendingRestart", "getPhoneState", "getSettings", "getStatus", "onSettingsRequest", "onStatus",
  "openConfigDir", "openLogs", "restartServer", "revealPhoneToken", "rotatePhoneToken", "saveSettings", "setPhoneAccess", "useBundledServer",
];
const SERVED_KEYS = [
  "checkForUpdates", "claimUpdateNotice", "downloadUpdate", "getUpdateState", "installUpdate", "onUpdateState", "openExternalPage", "openSettings", "platform",
  ...APP_SETTINGS_KEYS,
].sort();
const PUSH_KEYS = ["onSettingsRequest", "onStatus"];

describe("the preload bridge", () => {
  it("gives the served app window exactly the update and app settings calls", () => {
    assert.deepEqual(exposedAt("http:"), SERVED_KEYS);
  });

  it("keeps the status and Settings pushes off every page that is not the app's local server, such as a popup sent to a sign-in page", () => {
    for (const [protocol, hostname] of [["https:", "accounts.example.com"], ["https:", "127.0.0.1"], ["http:", "192.168.0.5"], ["http:", "localhost"]]) {
      const keys = exposedAt(protocol!, hostname);
      for (const key of PUSH_KEYS) assert.ok(!keys.includes(key), `${key} for ${protocol}//${hostname}`);
      assert.ok(keys.includes("getSettings"), "the calls stay, the main process checks the sender of each one");
    }
    for (const key of PUSH_KEYS) assert.ok(exposedAt("file:").includes(key), `${key} for the bundled pages`);
  });

  it("keeps the tray, window, quit and folder actions on bundled pages only", () => {
    const served = new Set(exposedAt("http:"));
    const bundled = exposedAt("file:");
    for (const key of SERVED_KEYS.filter((k) => k !== "openExternalPage")) assert.ok(bundled.includes(key), `bundled pages keep ${key}`);
    for (const key of ["getSettingsText", "openApp", "openGenerated", "closeWindow", "getTraySnapshot", "hideTrayPopup", "openInBrowser", "quit", "onTrayVisibility"]) {
      assert.ok(bundled.includes(key) && !served.has(key), `${key} stays bundled-only`);
    }
  });

  it("is only ever present inside Electron: the UI shows the desktop block off the bridge, so a browser session has none", () => {
    const shell = read("ui/src/lib/desktopShell.ts");
    assert.match(shell, /return window\.imggen2Desktop \?\? null;/);
    const settings = read("ui/src/components/SettingsWorkspace.tsx");
    assert.match(settings, /const inDesktopShell = Boolean\(desktopBridge\(\)\?\.openSettings\);/);
    assert.match(settings, /\{inDesktopShell \? \(\s*<SettingsSectionBlock id="desktop"/);
    assert.match(read("ui/src/components/DesktopSettingsRequestHost.tsx"), /if \(!bridge\?\.claimSettingsRequest\) return;/);
  });
});

describe("the app settings ipc channels", () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const calls: string[] = [];
  const env: Record<string, string> = {};
  const stored = { port: 47333, devLogging: false, nodeBinary: "", configDir: "", phoneAccess: true, phoneToken: "secret-token" } as Record<string, unknown>;
  const updates: Record<string, unknown>[] = [];
  const supervisor = { url: SERVER, ownership: "bundled", state: "stopped", snapshot: () => ({ state: "stopped" }) };
  let confirmAnswer = true;
  let precheckAnswer: { ok: boolean; unverified?: boolean; reason?: string } | undefined;
  let copyResult: unknown = true;
  const phone = { enabled: true, available: true, token: "secret-token", addresses: ["http://192.168.0.5:47333"] };
  let configDir = "/data/config";
  const folders = new Map([["/data/config", true], ["/data/file.txt", false]]);
  const { registerIpc } = runInNewContext(
    read("desktop/lib/ipc.mjs").replace(/^import .*;$/gm, "").replace("export function", "function") + "; ({ registerIpc })",
    {
      URL, process: { env, versions: {}, platform: "darwin", arch: "arm64" }, BrowserWindow: {},
      app: { getVersion: () => "1.0.0", getPath: () => "/data", getLocale: () => "en" },
      shell: { openPath: (dir: string) => { calls.push(`openPath:${dir}`); return ""; } },
      statSync: (dir: string) => {
        if (!folders.has(dir)) throw new Error("ENOENT");
        return { isDirectory: () => folders.get(dir) };
      },
      isLocalServerUrl, RESTART_KEYS, pendingRestartKeys: () => [], settingsText: () => ({}),
      ipcMain: { handle: (name: string, fn: (event: unknown) => unknown) => handlers.set(name, fn) },
    },
  );
  const note = (name: string) => () => { calls.push(name); return name; };
  registerIpc({
    settingsStore: { get: () => stored, update: (patch: Record<string, unknown>) => { calls.push("update"); updates.push(patch); return { ...stored, ...patch }; } },
    supervisor,
    info: {},
    actions: {
      phoneState: () => { calls.push("phoneState"); return { ...phone }; },
      setPhoneAccess: () => { calls.push("setPhoneAccess"); return { ...phone }; },
      rotatePhoneToken: () => { calls.push("rotatePhoneToken"); return { ...phone, token: "new-token" }; },
      copyPhoneValue: (kind: string) => { calls.push(`copy:${kind}`); return copyResult; },
      confirmPhoneOn: () => { calls.push("confirmPhoneOn"); return Promise.resolve(confirmAnswer); },
      confirmPhoneRotate: () => { calls.push("confirmPhoneRotate"); return Promise.resolve(confirmAnswer); },
      confirmPhoneReveal: () => { calls.push("confirmPhoneReveal"); return Promise.resolve(confirmAnswer); },
      restartServer: note("restartServer"), useBundledServer: note("useBundledServer"), openLogs: note("openLogs"), claimSettingsRequest: note("claimSettingsRequest"),
      armSettingsReturn: note("arm"), openSettings: note("openSettings"), updaterActive: true,
      configDir: () => configDir,
      confirmPathChange: (paths: Record<string, string>) => { calls.push(`confirmPaths:${Object.keys(paths).join(",")}`); return Promise.resolve(confirmAnswer); },
      confirmUseBundled: (options?: { unverified?: boolean }) => { calls.push(options?.unverified ? "confirmUseBundled:unverified" : "confirmUseBundled"); return Promise.resolve(confirmAnswer); },
      useBundledPrecheck: () => { calls.push("precheck"); return Promise.resolve(precheckAnswer ?? { ok: true, unverified: false }); },
    },
  });
  const appSettingsChannels = [
    "desktop:status", "desktop:settings:get", "desktop:settings:save", "desktop:settings:pending", "desktop:settings:claim-open", "desktop:info",
    "desktop:phone:get", "desktop:phone:set", "desktop:phone:rotate", "desktop:phone:copy", "desktop:phone:reveal", "desktop:server:restart", "desktop:server:use-bundled", "desktop:open-logs",
    "desktop:open-config-dir",
  ];
  const app = { senderFrame: { url: `${SERVER}/` } };
  const bundled = { senderFrame: { url: "file:///app/desktop/pages/settings.html" } };
  const call = (channel: string, event: unknown, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  /** Objects built inside the vm carry its own prototypes; copy them out before a strict deep comparison. */
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

  it("answer the app window's own server origin and bundled pages", async () => {
    for (const channel of appSettingsChannels) {
      assert.ok(handlers.get(channel), `${channel} is registered`);
      for (const url of [`${SERVER}/`, `${SERVER}/#settings`, "file:///app/desktop/pages/settings.html"]) {
        await assert.doesNotReject(async () => call(channel, { senderFrame: { url } }), `${channel} from ${url}`);
      }
    }
  });

  it("refuse a page on the LAN address, another port, another scheme or a remote host", () => {
    const before = calls.length;
    for (const channel of appSettingsChannels) {
      for (const url of ["http://192.168.0.5:47333/", "http://127.0.0.1:47334/", "https://127.0.0.1:47333/", "http://localhost:47333/", "https://example.com/", "about:blank", ""]) {
        assert.throws(() => call(channel, { senderFrame: { url } }), /untrusted sender/, `${channel} from ${url || "(no frame)"}`);
      }
      assert.throws(() => call(channel, {}), /untrusted sender/, `${channel} without a frame`);
    }
    assert.equal(calls.length, before, "a refused sender never reaches the main process action");
  });

  it("keep the shell-only channels off the app window", () => {
    for (const channel of ["desktop:settings:text", "desktop:quit", "desktop:open-in-browser", "desktop:open-app", "desktop:open-generated", "desktop:tray:snapshot", "desktop:close-self"]) {
      assert.throws(() => call(channel, app), /untrusted sender/, channel);
    }
  });

  it("hand the app window the settings without the LAN switch and token, and the bundled page the whole store", async () => {
    assert.deepEqual(Object.keys(await call("desktop:settings:get", app) as object).sort(), ["configDir", "devLogging", "nodeBinary", "port"]);
    assert.deepEqual(Object.keys(await call("desktop:settings:save", app, { devLogging: true }) as object).sort(), ["configDir", "devLogging", "nodeBinary", "port"]);
    assert.equal((await call("desktop:settings:get", bundled) as Record<string, unknown>).phoneToken, "secret-token");
  });

  it("keeps developmentFeatures out of a served save and lets the bundled page save it", async () => {
    updates.length = 0;
    await call("desktop:settings:save", app, { developmentFeatures: true, devLogging: true });
    await call("desktop:settings:save", bundled, { developmentFeatures: false });
    assert.deepEqual(plain(updates), [{ devLogging: true }, { developmentFeatures: false }]);
  });

  it("ask natively before the app window sets a program or folder path, and apply it only on a yes", async () => {
    calls.length = 0; updates.length = 0; confirmAnswer = false;
    await call("desktop:settings:save", app, { nodeBinary: "/tmp/x", autoUpdate: false });
    assert.deepEqual(calls.filter((c) => c.startsWith("confirm")), ["confirmPaths:nodeBinary"]);
    assert.deepEqual(plain(updates), [{ autoUpdate: false }], "a refused path never reaches the store");
    confirmAnswer = true; updates.length = 0;
    await call("desktop:settings:save", app, { nodeBinary: "/tmp/x", configDir: "/tmp/c" });
    assert.deepEqual(plain(updates), [{ nodeBinary: "/tmp/x", configDir: "/tmp/c" }]);
    assert.ok(calls.includes("confirmPaths:nodeBinary,configDir"));
  });

  it("do not ask for a cleared path, an unchanged path or a path set from a bundled page", async () => {
    calls.length = 0;
    await call("desktop:settings:save", app, { nodeBinary: "  ", configDir: "" });
    await call("desktop:settings:save", bundled, { nodeBinary: "/tmp/x" });
    assert.ok(!calls.some((c) => c.startsWith("confirm")), "no question");
  });

  it("refuse the calls that restart the server or change the phone switch from the app window while a guest server is in use", async () => {
    supervisor.ownership = "guest";
    try {
      calls.length = 0;
      for (const [channel, args] of [["desktop:phone:set", [true]], ["desktop:phone:rotate", []], ["desktop:server:restart", []]] as const) {
        assert.throws(() => call(channel, app, ...args), /refused while a server another program started/, channel);
        await assert.doesNotReject(async () => call(channel, bundled, ...args), `${channel} from the bundled page`);
      }
      assert.ok(!calls.includes("arm"), "a refused call arms nothing");
      await assert.doesNotReject(async () => call("desktop:settings:save", app, { autoUpdate: false }), "preferences stay editable");
    } finally {
      supervisor.ownership = "bundled";
    }
  });

  it("let the app window leave a guest server only after a native yes", async () => {
    supervisor.ownership = "guest";
    try {
      calls.length = 0; confirmAnswer = false;
      await call("desktop:server:use-bundled", app);
      assert.ok(calls.includes("confirmUseBundled") && !calls.includes("useBundledServer"));
      confirmAnswer = true;
      await call("desktop:server:use-bundled", app);
      assert.ok(calls.includes("useBundledServer"));
      calls.length = 0;
      await call("desktop:server:use-bundled", bundled);
      assert.ok(!calls.includes("confirmUseBundled") && calls.includes("useBundledServer"), "the bundled page is the user's own window");
    } finally {
      supervisor.ownership = "bundled";
    }
  });

  it("check the guest for generations before the app window's question, and say when it could not be checked", async () => {
    supervisor.ownership = "guest";
    try {
      calls.length = 0; confirmAnswer = true;
      precheckAnswer = { ok: false, reason: "busy" };
      assert.deepEqual(plain(await call("desktop:server:use-bundled", app)), { ok: false, reason: "busy" });
      const asked = () => calls.filter((name) => name !== "arm");
      assert.deepEqual(asked(), ["precheck"], "refused before anyone is asked");
      calls.length = 0;
      precheckAnswer = { ok: true, unverified: true };
      await call("desktop:server:use-bundled", app);
      assert.deepEqual(asked(), ["precheck", "confirmUseBundled:unverified", "useBundledServer"]);
    } finally {
      precheckAnswer = undefined;
      supervisor.ownership = "bundled";
    }
  });

  it("open the config folder only when it is a folder", async () => {
    calls.length = 0;
    assert.equal(await call("desktop:open-config-dir", app), "");
    assert.deepEqual(calls, ["openPath:/data/config"]);
    for (const dir of ["/data/file.txt", "/data/missing"]) {
      calls.length = 0; configDir = dir;
      assert.notEqual(await call("desktop:open-config-dir", app), "");
      assert.ok(!calls.some((c) => c.startsWith("openPath")), `${dir} is not opened`);
    }
    configDir = "/data/config";
  });

  it("arm the return to Settings when the app window asks for a restart, and not for the bundled page", async () => {
    for (const [channel, args] of [["desktop:phone:set", [true]], ["desktop:phone:rotate", []], ["desktop:server:restart", []], ["desktop:server:use-bundled", []]] as const) {
      calls.length = 0;
      await call(channel, app, ...args);
      assert.ok(calls.includes("arm"), `${channel} from the app window`);
      calls.length = 0;
      await call(channel, bundled, ...args);
      assert.ok(!calls.includes("arm"), `${channel} from the bundled page`);
    }
  });

  it("ask natively before the app window opens phone access, and change nothing on a no", async () => {
    calls.length = 0; confirmAnswer = false;
    const declined = plain(await call("desktop:phone:set", app, true)) as Record<string, unknown>;
    assert.deepEqual(calls.filter((c) => c.startsWith("confirm")), ["confirmPhoneOn"]);
    assert.ok(!calls.includes("setPhoneAccess"), "a refused switch never reaches the main process action");
    assert.equal(declined.declined, true);
    assert.equal(declined.token, null);
    calls.length = 0; confirmAnswer = true;
    const accepted = plain(await call("desktop:phone:set", app, true)) as Record<string, unknown>;
    assert.ok(calls.includes("confirmPhoneOn") && calls.includes("setPhoneAccess"));
    assert.equal(accepted.declined, undefined);
    assert.equal(accepted.token, null, "the answer carries no token either");
  });

  it("let the app window switch phone access off without a question, and the bundled page do anything without one", async () => {
    calls.length = 0; confirmAnswer = false;
    await call("desktop:phone:set", app, false);
    assert.ok(calls.includes("setPhoneAccess") && !calls.some((c) => c.startsWith("confirm")));
    calls.length = 0;
    const set = plain(await call("desktop:phone:set", bundled, true)) as Record<string, unknown>;
    const rotated = plain(await call("desktop:phone:rotate", bundled)) as Record<string, unknown>;
    const revealed = await call("desktop:phone:reveal", bundled);
    assert.ok(!calls.some((c) => c.startsWith("confirm")), "the bundled page is the user's own window");
    assert.deepEqual([set.token, rotated.token, revealed], ["secret-token", "new-token", "secret-token"]);
    confirmAnswer = true;
  });

  it("ask natively before the app window reissues the token, and answer without the new token", async () => {
    calls.length = 0; confirmAnswer = false;
    const declined = plain(await call("desktop:phone:rotate", app)) as Record<string, unknown>;
    assert.deepEqual(calls.filter((c) => c.startsWith("confirm")), ["confirmPhoneRotate"]);
    assert.ok(!calls.includes("rotatePhoneToken"));
    assert.equal(declined.declined, true);
    calls.length = 0; confirmAnswer = true;
    const accepted = plain(await call("desktop:phone:rotate", app)) as Record<string, unknown>;
    assert.ok(calls.includes("rotatePhoneToken"));
    assert.equal(accepted.token, null);
    assert.ok(!JSON.stringify(accepted).includes("new-token"));
  });

  it("give the app window the phone state without the token, and the bundled page the token", async () => {
    const served = plain(await call("desktop:phone:get", app)) as Record<string, unknown>;
    assert.equal(served.token, null);
    assert.equal(served.configured, true);
    assert.equal(served.enabled, true);
    assert.ok(!JSON.stringify(served).includes("secret-token"));
    assert.equal((await call("desktop:phone:get", bundled) as Record<string, unknown>).token, "secret-token");
  });

  it("copy in the main process and hand the page only a yes or no, never the value", async () => {
    calls.length = 0;
    copyResult = "secret-token";
    try {
      for (const sender of [app, bundled]) assert.equal(await call("desktop:phone:copy", sender, "token"), false, "anything but a plain true is a no");
    } finally {
      copyResult = true;
    }
    assert.equal(await call("desktop:phone:copy", app, "token"), true);
    assert.deepEqual(calls, ["confirmPhoneReveal", "copy:token", "copy:token", "confirmPhoneReveal", "copy:token"]);
  });

  it("copy the token for the app window only after a native yes, and the address without asking", async () => {
    calls.length = 0; confirmAnswer = false;
    try {
      assert.equal(await call("desktop:phone:copy", app, "token"), false);
      assert.deepEqual(calls, ["confirmPhoneReveal"], "a refused question copies nothing");
      calls.length = 0;
      assert.equal(await call("desktop:phone:copy", app, "address"), true);
      assert.equal(await call("desktop:phone:copy", bundled, "token"), true);
      assert.deepEqual(calls, ["copy:address", "copy:token"], "the address and the bundled page never ask");
    } finally {
      confirmAnswer = true;
    }
  });

  it("show the app window the token only after a native yes", async () => {
    calls.length = 0; confirmAnswer = false;
    assert.equal(await call("desktop:phone:reveal", app), null);
    assert.deepEqual(calls, ["confirmPhoneReveal"], "a refused question reads nothing");
    confirmAnswer = true;
    assert.equal(await call("desktop:phone:reveal", app), "secret-token");
  });

  it("arm only for a save that changes a restart-bound value", async () => {
    calls.length = 0;
    await call("desktop:settings:save", app, { autoUpdate: false });
    await call("desktop:settings:save", app, { port: 47333 });
    assert.deepEqual(calls, ["update", "update"]);
    await call("desktop:settings:save", app, { port: 47400 });
    assert.deepEqual(calls, ["update", "update", "arm", "update"]);
  });

  it("stay available in the offline preview only as reads", async () => {
    env.IMGGEN2_OFFLINE_PREVIEW = "1";
    try {
      for (const channel of ["desktop:status", "desktop:settings:get", "desktop:info", "desktop:phone:get", "desktop:settings:pending", "desktop:settings:claim-open"]) {
        await assert.doesNotReject(async () => call(channel, app), channel);
      }
      for (const channel of ["desktop:settings:save", "desktop:phone:set", "desktop:server:restart", "desktop:open-logs", "desktop:open-config-dir"]) {
        assert.throws(() => call(channel, app), /Offline preview/, channel);
      }
    } finally {
      delete env.IMGGEN2_OFFLINE_PREVIEW;
    }
  });
});

describe("the settings store behind the save channel", () => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-inapp-settings-"));
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("keeps the stored value when a patch carries one it would not accept, instead of falling back to the default", () => {
    const store = new SettingsStore(join(dir, "desktop-settings.json"));
    store.update({ port: 50000, autoUpdate: false });
    for (const port of [99, 70000, "x", null, 47.5]) assert.equal(store.update({ port }).port, 50000, `port ${String(port)}`);
    const kept = store.update({ autoUpdate: "no", existingServer: "bogus", nodeBinary: 5, devLogging: 1 });
    assert.deepEqual([kept.autoUpdate, kept.existingServer, kept.nodeBinary, kept.devLogging], [false, "ask", "", false]);
    assert.equal(store.update({ port: 50001 }).port, 50001, "a valid port still changes");
  });

  it("never lets a patch set the phone switch or token", () => {
    const store = new SettingsStore(join(dir, "phone-settings.json"));
    const next = store.update({ phoneAccess: true, phoneToken: "x".repeat(32) });
    assert.equal(next.phoneAccess, false);
    assert.equal(next.phoneToken, "");
  });
});

describe("the native questions for the app window's requests", () => {
  it("list the requested paths in the dialog and answer true only for the first button", async () => {
    const shown: { parent?: unknown; options: { detail: string; buttons: string[] } }[] = [];
    let response = 0;
    const dialog = {
      showMessageBox: (...args: unknown[]) => {
        const options = args[args.length - 1] as { detail: string; buttons: string[] };
        shown.push({ parent: args.length > 1 ? args[0] : undefined, options });
        return Promise.resolve({ response });
      },
    };
    const parent = { id: "main" };
    const confirm = createServedConfirm({ dialog, getParent: () => parent, locale: () => "en" });
    assert.equal(await confirm.confirmPathChange({ nodeBinary: "/opt/node", configDir: "/srv/cfg" }), true);
    assert.ok(shown[0]!.options.detail.includes("/opt/node") && shown[0]!.options.detail.includes("/srv/cfg"));
    assert.equal(shown[0]!.parent, parent);
    response = 1;
    assert.equal(await confirm.confirmUseBundled(), false);
    const orphan = createServedConfirm({ dialog, getParent: () => null, locale: () => "ko" });
    await orphan.confirmUseBundled();
    assert.equal(shown[2]!.parent, undefined, "no window to attach to");
  });

  it("ask the phone questions with the same first-button rule", async () => {
    let response = 0;
    const asked: string[] = [];
    const dialog = { showMessageBox: (options: { message: string }) => { asked.push(options.message); return Promise.resolve({ response }); } };
    const confirm = createServedConfirm({ dialog, getParent: () => null, locale: () => "en" });
    const questions = [confirm.confirmPhoneOn, confirm.confirmPhoneRotate, confirm.confirmPhoneReveal];
    for (const ask of questions) assert.equal(await ask(), true);
    response = 1;
    for (const ask of questions) assert.equal(await ask(), false);
    assert.equal(new Set(asked.slice(0, 3)).size, 3, "each question has its own words");
  });

  it("have every word in all four locales", () => {
    const shape = (tag: string) => JSON.stringify(Object.keys(servedConfirmText(tag)).sort());
    for (const tag of ["ko", "zh-Hans", "zh-Hant"]) assert.equal(shape(tag), shape("en"), tag);
    assert.notEqual(servedConfirmText("ko"), servedConfirmText("en"));
  });
});

describe("Cmd+, and the tray's Settings", () => {
  const windowAt = (url: string) => {
    const sent: string[] = [];
    return { sent, webContents: { getURL: () => url, send: (channel: string) => sent.push(channel) } };
  };

  it("fall back to the native window when no server is up", () => {
    let shown = 0;
    let native = 0;
    const settings = createInAppSettings({ getServerUrl: () => null, showMain: () => { shown += 1; return windowAt(""); }, showNative: () => { native += 1; } });
    assert.equal(settings.open(), false);
    settings.actions.openSettings();
    assert.equal(shown, 0);
    assert.equal(native, 1, "the native settings window is the recovery path");
    assert.equal(settings.claim(), false);
  });

  it("push to a window that already shows the server and keep the request until the page claims it", () => {
    const win = windowAt(`${SERVER}/#create`);
    const settings = createInAppSettings({ getServerUrl: () => SERVER, showMain: () => win });
    assert.equal(settings.open(), true);
    assert.deepEqual(win.sent, [SETTINGS_REQUEST_CHANNEL]);
    assert.equal(settings.claim(), true);
    assert.equal(settings.claim(), false, "one claim per request");
  });

  it("hold the request for a window that is still loading, and drop it after the time limit", () => {
    let now = 1_000;
    const win = windowAt("");
    const settings = createInAppSettings({ getServerUrl: () => SERVER, showMain: () => win, now: () => now });
    assert.equal(settings.open(), true);
    assert.deepEqual(win.sent, [], "nothing to push to a page that is not up");
    now += SETTINGS_REQUEST_TTL_MS - 1;
    assert.equal(settings.claim(), true);
    settings.open();
    now += SETTINGS_REQUEST_TTL_MS + 1;
    assert.equal(settings.claim(), false);
  });

  it("bring the reloaded page back to Settings once an app-window restart has really started and the server is up", () => {
    let now = 1_000;
    const settings = createInAppSettings({ getServerUrl: () => SERVER, showMain: () => windowAt(SERVER), now: () => now });
    settings.arm();
    assert.equal(settings.claim(), false, "nothing is remembered before a restart starts");
    settings.noteServerState("starting");
    assert.equal(settings.claim(), false, "nor while the server is starting");
    now += SETTINGS_REQUEST_TTL_MS * 3;
    settings.noteServerState("running");
    assert.equal(settings.claim(), true, "the 30 s window runs from the server coming up, however long the restart question or start took");
    assert.equal(settings.claim(), false);
  });

  it("leave no request behind for a restart that never started, a failed start or a stale arm", () => {
    let now = 1_000;
    const settings = createInAppSettings({ getServerUrl: () => SERVER, showMain: () => windowAt(SERVER), now: () => now });
    settings.arm();
    settings.noteServerState("running");
    assert.equal(settings.claim(), false, "a cancelled question starts no restart");
    settings.arm();
    settings.noteServerState("starting");
    settings.noteServerState("error");
    settings.noteServerState("running");
    assert.equal(settings.claim(), false, "a failed start gives up");
    settings.arm();
    now += RESTART_ARM_TTL_MS + 1;
    settings.noteServerState("starting");
    settings.noteServerState("running");
    assert.equal(settings.claim(), false, "an old arm expires");
  });

  it("are wired to the app window, with the native window kept as the recovery path", () => {
    assert.match(read("desktop/lib/menu.mjs"), /accelerator: "Cmd\+,", click: \(\) => actions\.openSettings\(\)/);
    assert.match(read("desktop/lib/tray.mjs"), /click: \(\) => this\.actions\.openSettings\(\)/);
    assert.match(read("desktop/lib/windows.mjs"), /showSettings\(\) \{/);
    assert.match(read("desktop/lib/windows.mjs"), /SETTINGS_PAGE = join\(desktopDir, "pages", "settings\.html"\)/);
  });
});

describe("the in-app block's words", () => {
  const locales = Object.fromEntries(["en", "ko", "zh-Hans", "zh-Hant"].map((l) => [l, JSON.parse(read(`ui/src/i18n/${l}.json`))]));
  const files = ["DesktopSettingsSection", "DesktopServerRows", "DesktopPhoneRows", "DesktopStartupRows", "DesktopPathRows", "DesktopSettingsRows"];
  const keys = [...new Set(files.flatMap((f) => [...read(`ui/src/components/settings/${f}.tsx`).matchAll(/t\("(settings\.desktop\.[\w.]+)"/g)].map((m) => m[1]!)))];
  const at = (tree: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], tree);

  it("has a word for every key in all four locales", () => {
    assert.ok(keys.length > 40, `found ${keys.length} keys`);
    for (const [locale, tree] of Object.entries(locales)) {
      for (const key of keys) assert.equal(typeof at(tree, key), "string", `${locale} ${key}`);
    }
  });
});
