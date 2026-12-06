import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettingsStore } from "../desktop/lib/settings.mjs";
import { desktopRuntimeEnv } from "../desktop/lib/runtime-env.mjs";
import {
  createPhoneController, isPhoneToken, lanAddresses, newPhoneToken, phoneHeadersFor, phoneState, withPhoneToken,
} from "../desktop/lib/phone-access.mjs";
import { createBusyGuard, serverBusy } from "../desktop/lib/busy-guard.mjs";
import { PHONE_LOCALES, phoneText, resolvePhoneLocale } from "../desktop/lib/phone-text.mjs";
import { isolationEnv } from "./_isolatedEnv.ts";

const root = mkdtempSync(join(tmpdir(), "imggen2-phone-access-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const freshStore = (name: string) => createSettingsStore(mkdtempSync(join(root, `${name}-`)));
const read = (store: { filePath: string }) => JSON.parse(readFileSync(store.filePath, "utf8")) as Record<string, unknown>;

describe("phone access token", () => {
  it("is 160 bits of lowercase base32 and different every time", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const token = newPhoneToken();
      assert.match(token, /^[a-z2-7]{32}$/);
      assert.ok(isPhoneToken(token));
      seen.add(token);
    }
    assert.equal(seen.size, 200);
  });

  it("encodes the bytes it is given as base32 (known answer)", () => {
    assert.equal(newPhoneToken(() => Buffer.from(Array.from({ length: 20 }, (_, i) => i))), "aaaqeayeaudaocajbifqydiob4ibceqt");
  });

  it("rejects anything that is not exactly that shape", () => {
    for (const bad of ["", "short", "A".repeat(32), "a".repeat(31), "a".repeat(33), "a1".repeat(16), null, undefined, 7]) assert.equal(isPhoneToken(bad), false);
  });
});

describe("phone access settings", () => {
  it("is off with no token by default", () => {
    const store = freshStore("default");
    assert.deepEqual([store.get().phoneAccess, store.get().phoneToken], [false, ""]);
  });

  it("turning it on makes a token and keeps it in the settings file with mode 0600; the change event names both keys", () => {
    const store = freshStore("on");
    const events: string[][] = [];
    store.onChange((_next: unknown, changed: string[]) => events.push(changed));
    const on = store.setPhoneAccess(true);
    assert.equal(on.phoneAccess, true);
    assert.ok(isPhoneToken(on.phoneToken));
    assert.deepEqual(events, [["phoneAccess", "phoneToken"]]);
    assert.equal(read(store).phoneToken, on.phoneToken);
    if (process.platform !== "win32") assert.equal(statSync(store.filePath).mode & 0o777, 0o600);
  });

  it("turning it off discards the token from memory and from the file, and the next 'on' makes a different one", () => {
    const store = freshStore("off");
    const first = store.setPhoneAccess(true).phoneToken;
    const off = store.setPhoneAccess(false);
    assert.deepEqual([off.phoneAccess, off.phoneToken], [false, ""]);
    assert.deepEqual([read(store).phoneAccess, read(store).phoneToken], [false, ""]);
    assert.ok(!readFileSync(store.filePath, "utf8").includes(first));
    const second = store.setPhoneAccess(true).phoneToken;
    assert.notEqual(second, first);
  });

  it("reissuing replaces the token (and does nothing while the switch is off)", () => {
    const store = freshStore("rotate");
    assert.equal(store.rotatePhoneToken().phoneToken, "");
    const first = store.setPhoneAccess(true).phoneToken;
    const events: string[][] = [];
    store.onChange((_next: unknown, changed: string[]) => events.push(changed));
    const second = store.rotatePhoneToken().phoneToken;
    assert.ok(isPhoneToken(second));
    assert.notEqual(second, first);
    assert.deepEqual(events, [["phoneToken"]]);
    assert.equal(read(store).phoneToken, second);
  });

  it("the page's save call cannot switch it on or choose a token", () => {
    const store = freshStore("patch");
    store.update({ phoneAccess: true, phoneToken: "a".repeat(32), autoUpdate: false });
    assert.deepEqual([store.get().phoneAccess, store.get().phoneToken, store.get().autoUpdate], [false, "", false]);
    store.setPhoneAccess(true);
    const token = store.get().phoneToken;
    store.update({ phoneAccess: false, phoneToken: "b".repeat(32) });
    assert.deepEqual([store.get().phoneAccess, store.get().phoneToken], [true, token]);
  });

  it("a hand-edited file with the switch on and no well-formed token reads as off", () => {
    const dir = mkdtempSync(join(root, "edited-"));
    writeFileSync(join(dir, "desktop-settings.json"), JSON.stringify({ phoneAccess: true, phoneToken: "not-a-token" }));
    const store = createSettingsStore(dir);
    assert.deepEqual([store.get().phoneAccess, store.get().phoneToken], [false, ""]);
  });

  it("survives a restart of the desktop: the same token comes back while the switch stays on", () => {
    const dir = mkdtempSync(join(root, "restart-"));
    const token = createSettingsStore(dir).setPhoneAccess(true).phoneToken;
    assert.equal(createSettingsStore(dir).get().phoneToken, token);
  });
});

describe("the server environment follows the switch", () => {
  const inherited = { PATH: "/usr/bin", IMGGEN2_HOST: "0.0.0.0", IMGGEN2_LAN_TOKEN: "inherited" };

  it("off: loopback and no token, whatever the shell exported", () => {
    for (const forServer of [true, false]) {
      const env = desktopRuntimeEnv({ port: 4555 }, { forServer, base: inherited }) as Record<string, string | undefined>;
      assert.equal(env.IMGGEN2_HOST, "127.0.0.1");
      assert.equal(env.IMGGEN2_LAN_TOKEN, undefined);
    }
  });

  it("on: wildcard bind and the desktop's token, for the server and for the CLI that asks about it", () => {
    const token = newPhoneToken();
    for (const forServer of [true, false]) {
      const env = desktopRuntimeEnv({ port: 4555, phoneAccess: true, phoneToken: token }, { forServer, base: { PATH: "/usr/bin" } }) as Record<string, string | undefined>;
      assert.equal(env.IMGGEN2_HOST, "0.0.0.0");
      assert.equal(env.IMGGEN2_LAN_TOKEN, token);
    }
  });

  it("on with a malformed token is still off", () => {
    const env = desktopRuntimeEnv({ port: 1, phoneAccess: true, phoneToken: "x" }, { base: {} }) as Record<string, string | undefined>;
    assert.deepEqual([env.IMGGEN2_HOST, env.IMGGEN2_LAN_TOKEN], ["127.0.0.1", undefined]);
  });

  it("the token header goes only to the desktop's own server origin, and only while the switch is on", () => {
    const token = newPhoneToken();
    const on = { phoneAccess: true, phoneToken: token };
    const own = "http://localhost:47343";
    assert.deepEqual(phoneHeadersFor(`${own}/api/health`, own, on, "bundled"), { "x-imggen2-token": token });
    assert.deepEqual(phoneHeadersFor("http://localhost:47344/api/health", own, on, "bundled"), {});
    assert.deepEqual(phoneHeadersFor("http://example.com/x", own, on, "bundled"), {});
    assert.deepEqual(phoneHeadersFor(`${own}/api/health`, own, { phoneAccess: false, phoneToken: "" }, "bundled"), {});
    assert.deepEqual(phoneHeadersFor(`${own}/api/health`, null, on, "bundled"), {});
  });

  it("never sends the token to a server another program started, even at the origin the desktop attached to", () => {
    const on = { phoneAccess: true, phoneToken: newPhoneToken() };
    const attached = "http://localhost:47343";
    for (const ownership of ["guest", null, undefined, "", "other"]) {
      assert.deepEqual(phoneHeadersFor(`${attached}/api/inflight`, attached, on, ownership as never), {}, String(ownership));
    }
  });

  it("the main process's own reads (tray, busy check) follow the same rule", async () => {
    const token = newPhoneToken();
    const settings = { phoneAccess: true, phoneToken: token };
    const sent: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: { headers?: Record<string, string> } = {}) => { sent.push({ url, headers: init.headers ?? {} }); return {}; }) as never;
    const asOwner = (ownership: string | null) => withPhoneToken(fetchImpl, () => settings, () => ({ url: "http://localhost:47343", ownership }));

    await asOwner("bundled")("http://localhost:47343/api/inflight", { headers: { accept: "application/json" } });
    assert.deepEqual(sent.at(-1)!.headers, { accept: "application/json", "x-imggen2-token": token });
    await asOwner("bundled")("http://localhost:9/api/inflight");
    assert.deepEqual(sent.at(-1)!.headers, {}, "another origin");
    for (const ownership of ["guest", null]) {
      await asOwner(ownership)("http://localhost:47343/api/inflight");
      assert.deepEqual(sent.at(-1)!.headers, {}, String(ownership));
    }
  });
});

describe("what the settings page shows", () => {
  const interfaces = {
    lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    utun: [{ address: "169.254.3.4", family: "IPv4", internal: false }],
    en1: [{ address: "203.0.113.9", family: "IPv4", internal: false }, { address: "fe80::1", family: "IPv6", internal: false }],
    en0: [{ address: "192.168.50.153", family: "IPv4", internal: false }],
  };

  it("lists reachable IPv4 addresses, private ranges first, without loopback, link-local or IPv6", () => {
    assert.deepEqual(lanAddresses(interfaces as never), ["192.168.50.153", "203.0.113.9"]);
  });

  it("shows address and token only while on", () => {
    const off = phoneState({ settings: { phoneAccess: false, phoneToken: "", port: 47343 }, status: { ownership: "bundled" }, interfaces: interfaces as never });
    assert.deepEqual(off, { enabled: false, available: true, token: "", addresses: [] });
    const token = newPhoneToken();
    const on = phoneState({ settings: { phoneAccess: true, phoneToken: token, port: 47343 }, status: { ownership: "bundled" }, interfaces: interfaces as never });
    assert.deepEqual([on.enabled, on.token, on.addresses], [true, token, ["http://192.168.50.153:47343", "http://203.0.113.9:47343"]]);
  });

  it("is unavailable while another program's server is in use", () => {
    assert.equal(phoneState({ settings: { phoneAccess: false, phoneToken: "", port: 1 }, status: { ownership: "guest" }, interfaces: {} }).available, false);
  });

  it("has the same words in all four locales", () => {
    const keys = Object.keys(phoneText("en")).sort();
    assert.ok(keys.length > 10);
    for (const locale of PHONE_LOCALES) {
      const text = phoneText(locale) as Record<string, string>;
      assert.deepEqual(Object.keys(text).sort(), keys, locale);
      for (const key of keys) assert.ok(text[key] && text[key].trim(), `${locale}.${key}`);
    }
    assert.match(phoneText("ko").firewall, /방화벽/);
    assert.deepEqual(["ko-KR", "zh-CN", "zh-TW", "zh-Hant-HK", "en-US", "fr"].map(resolvePhoneLocale), ["ko", "zh-Hans", "zh-Hant", "zh-Hant", "en", "en"]);
  });
});

describe("restarting for a phone change", () => {
  function setup({ jobs, fetchFails = false, ownership = "bundled", state = "running", answer = true }: { jobs?: unknown[]; fetchFails?: boolean; ownership?: string; state?: string; answer?: boolean }) {
    const store = freshStore("controller");
    const asked: unknown[] = [];
    const fetchImpl = async () => {
      if (fetchFails) throw new Error("socket hang up");
      return { ok: true, json: async () => ({ jobs: jobs ?? [] }) };
    };
    const getStatus = () => ({ ownership, state, url: "http://localhost:1" });
    // The real busy guard every stop shares; its question answers "now" for a Yes and "cancel" for a No.
    const guard = createBusyGuard({
      getStatus, fetchImpl: fetchImpl as never,
      ask: async ({ busy }: { busy: unknown }) => { asked.push(busy); return answer ? "now" : "cancel"; },
    });
    const controller = createPhoneController({
      settingsStore: store, getStatus, confirmStop: guard.confirmStop, interfaces: {} as never,
    });
    return { store, controller, asked };
  }

  it("changes at once when nothing is generating", async () => {
    const { store, controller, asked } = setup({ jobs: [] });
    const state = await controller.setEnabled(true);
    assert.deepEqual([state.enabled, store.get().phoneAccess, asked.length], [true, true, 0]);
  });

  it("asks first when a generation is running, and a No leaves everything as it was", async () => {
    const { store, controller, asked } = setup({ jobs: [{ requestId: "r1" }], answer: false });
    const state = await controller.setEnabled(true);
    assert.deepEqual([state.enabled, store.get().phoneAccess, store.get().phoneToken], [false, false, ""]);
    assert.deepEqual(asked, [{ busy: true, unknown: false, jobs: 1, ids: ["r1"] }]);
  });

  it("goes ahead on a Yes", async () => {
    const { store, controller } = setup({ jobs: [{ requestId: "r1" }], answer: true });
    assert.equal((await controller.setEnabled(true)).enabled, true);
    assert.equal(store.get().phoneAccess, true);
  });

  it("asks too when it cannot tell whether a generation is running", async () => {
    const { controller, asked } = setup({ fetchFails: true, answer: false });
    await controller.setEnabled(true);
    assert.deepEqual(asked, [{ busy: true, unknown: true, jobs: 0, ids: [] }]);
  });

  it("does not ask when the server is not running, and reissuing asks like the others", async () => {
    const stopped = setup({ state: "stopped" });
    await stopped.controller.setEnabled(true);
    assert.equal(stopped.asked.length, 0);
    const busy = setup({ jobs: [{ requestId: "r1" }], answer: false });
    busy.store.setPhoneAccess(true);
    const before = busy.store.get().phoneToken;
    await busy.controller.rotate();
    assert.equal(busy.store.get().phoneToken, before);
    assert.equal(busy.asked.length, 1);
  });

  it("changes nothing for a server another program started", async () => {
    const { store, controller, asked } = setup({ ownership: "guest" });
    assert.equal((await controller.setEnabled(true)).enabled, false);
    assert.deepEqual([store.get().phoneAccess, asked.length], [false, 0]);
  });

  it("reads the in-flight list the way the tray does, and a refusal counts as unknown", async () => {
    const refused = await serverBusy({ url: "http://localhost:1", fetchImpl: (async () => ({ ok: false, json: async () => ({}) })) as never });
    assert.deepEqual(refused, { busy: true, unknown: true, jobs: 0, ids: [] });
    assert.deepEqual(await serverBusy({ url: null, fetchImpl: (async () => { throw new Error("no"); }) as never }), { busy: false, unknown: false, jobs: 0, ids: [] });
  });
});

// The real server, started the way the desktop starts it (its environment comes from desktopRuntimeEnv).
describe("the real server follows the switch", { timeout: 120_000 }, () => {
  const repository = join(import.meta.dirname, "..");
  const children = new Set<ChildProcess>();
  after(async () => { for (const child of children) await stopServer(child); });

  async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
    });
  }

  async function startServer(settings: Record<string, unknown>, port: number, configDir: string): Promise<ChildProcess> {
    const env = {
      ...desktopRuntimeEnv({ ...settings, port, configDir }, { forServer: true, base: { PATH: process.env.PATH ?? "", ...isolationEnv() } }),
      IMGGEN2_NO_OAUTH_PROXY: "1", IMGGEN2_DISABLE_UPDATE_CHECK: "1",
    } as NodeJS.ProcessEnv;
    const child = spawn(process.execPath, ["--import", "tsx", "server.ts"], { cwd: repository, env, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    await new Promise<void>((resolve, reject) => {
      let log = "";
      const onData = (buf: Buffer) => { log += String(buf); if (/HeiTuz server running at/.test(log)) { cleanup(); resolve(); } };
      const onExit = (code: number | null) => { cleanup(); reject(new Error(`server exited with ${code} before it was ready:\n${log}`)); };
      const cleanup = () => { child.stdout!.off("data", onData); child.stderr!.off("data", onData); child.off("exit", onExit); };
      child.stdout!.on("data", onData); child.stderr!.on("data", onData); child.once("exit", onExit);
    });
    return child;
  }

  async function stopServer(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) { children.delete(child); return; }
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    await exited;
    children.delete(child);
  }

  const get = (port: number, path: string, token?: string) =>
    fetch(`http://127.0.0.1:${port}${path}`, { headers: token ? { "x-imggen2-token": token } : {} });

  /** The address the server listens on, from the OS (skipped where lsof does not exist). */
  function listenAddress(child: ChildProcess, port: number): string | null {
    const out = spawnSync("lsof", ["-nP", "-a", "-p", String(child.pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
    if (out.error || out.status !== 0) return null;
    return out.stdout.split("\n").find((line) => line.startsWith("n"))?.slice(1) ?? null;
  }

  it("off: loopback bind and no token; on: wildcard bind and 401 without the token; reissue: the old token stops working; off again: open to loopback only", async (t) => {
    const store = freshStore("real");
    const configDir = mkdtempSync(join(root, "real-config-"));
    const port = await freePort();

    let child = await startServer(store.get(), port, configDir);
    assert.equal((await get(port, "/api/auth/lan/session").then((r) => r.json())).mode, "local");
    assert.equal((await get(port, "/api/history")).status, 200, "no token is needed while it is off");
    const offBind = listenAddress(child, port);
    if (offBind) assert.equal(offBind, `127.0.0.1:${port}`);
    else t.diagnostic("lsof is not available here: the listen address was not read from the OS (the session mode above still shows it)");
    await stopServer(child);

    const token1 = store.setPhoneAccess(true).phoneToken;
    child = await startServer(store.get(), port, configDir);
    assert.equal((await get(port, "/api/auth/lan/session").then((r) => r.json())).mode, "lan");
    assert.equal((await get(port, "/api/history")).status, 401, "no token");
    assert.equal((await get(port, "/api/history", "wrong-token")).status, 401, "wrong token");
    assert.equal((await get(port, "/api/history", token1)).status, 200, "right token");
    const onBind = listenAddress(child, port);
    if (onBind) assert.equal(onBind, `*:${port}`);
    await stopServer(child);

    const token2 = store.rotatePhoneToken().phoneToken;
    assert.notEqual(token2, token1);
    child = await startServer(store.get(), port, configDir);
    assert.equal((await get(port, "/api/history", token1)).status, 401, "the old token is dead after a reissue");
    assert.equal((await get(port, "/api/history", token2)).status, 200, "the new token works");
    await stopServer(child);

    store.setPhoneAccess(false);
    child = await startServer(store.get(), port, configDir);
    assert.equal((await get(port, "/api/auth/lan/session").then((r) => r.json())).mode, "local");
    assert.equal((await get(port, "/api/history")).status, 200);
    assert.equal((await get(port, "/api/history", token2)).status, 200, "a header is ignored while it is off, and the discarded token is not stored anywhere");
    assert.ok(!readFileSync(store.filePath, "utf8").includes(token2));
    await stopServer(child);
  });
});
