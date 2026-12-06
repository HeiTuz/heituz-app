import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStatus, parseStop, runBundledCli } from "../desktop/lib/runtime-cli.mjs";
import { desktopRuntimeEnv } from "../desktop/lib/runtime-env.mjs";

const FULL = { manager: { state: "absent" }, serviceOwnership: "unmanaged", stoppable: false };
const status = (liveness: string, extra: Record<string, unknown> = {}) => JSON.stringify({ schema: "imggen2-status/1", liveness, runtime: liveness === "live" ? { pid: 5, url: "http://127.0.0.1:1" } : null, ...FULL, ...extra });

describe("bundled CLI answers", () => {
  it("accepts a status only when its exit code matches its liveness", () => {
    assert.equal(parseStatus({ code: 0, stdout: status("live"), stderr: "" }).ok, true);
    assert.equal(parseStatus({ code: 3, stdout: status("absent-proven"), stderr: "" }).ok, true);
    assert.equal(parseStatus({ code: 1, stdout: status("unknown"), stderr: "" }).ok, true);
    assert.equal(parseStatus({ code: 0, stdout: status("absent-proven"), stderr: "" }).ok, false);
    assert.equal(parseStatus({ code: 0, stdout: "garbage", stderr: "" }).ok, false);
    assert.equal(parseStatus({ code: 0, stdout: JSON.stringify({ schema: "imggen2-status/2", liveness: "live" }), stderr: "" }).ok, false);
    assert.match(parseStatus({ code: null, stdout: "", stderr: "", error: "timed out" }).reason, /timed out/);
  });

  it("rejects an incomplete answer instead of deciding from it", () => {
    // Review finding: exit 3 with only schema + liveness must not authorise a spawn.
    assert.equal(parseStatus({ code: 3, stdout: JSON.stringify({ schema: "imggen2-status/1", liveness: "absent-proven" }), stderr: "" }).ok, false);
    assert.equal(parseStatus({ code: 0, stdout: status("live", { runtime: { url: "x" } }), stderr: "" }).ok, false);
    assert.equal(parseStatus({ code: 3, stdout: status("absent-proven", { manager: { state: "bound" } }), stderr: "" }).ok, false);
  });

  it("accepts a stop only when the report and exit code agree", () => {
    const doc = (ok: boolean) => JSON.stringify({ schema: "imggen2-stop/1", ok, runtimeDown: ok });
    assert.equal(parseStop({ code: 0, stdout: doc(true), stderr: "" }).ok, true);
    assert.equal(parseStop({ code: 1, stdout: doc(false), stderr: "" }).ok, true);
    assert.equal(parseStop({ code: 0, stdout: doc(false), stderr: "" }).ok, false);
  });
});

describe("runBundledCli", () => {
  it("runs bin/imggen2.js with the desktop's port and config dir, and honours the timeout", async () => {
    const root = mkdtempSync(join(tmpdir(), "imggen2-bundled-cli-"));
    try {
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin", "imggen2.js"), "if (process.argv.includes('hang')) setInterval(() => {}, 1000); else console.log(JSON.stringify({ port: process.env.IMGGEN2_PORT, dir: process.env.IMGGEN2_CONFIG_DIR, desktop: process.env.IMGGEN2_DESKTOP ?? null }));");
      const env = desktopRuntimeEnv({ port: 4555, configDir: "/tmp/imggen2-custom" }, { base: { PATH: process.env.PATH, IMGGEN2_DESKTOP: "1" } });
      const command = { bin: process.execPath, env: {} };
      const ok = await runBundledCli({ rootDir: root, args: ["status"], env, command });
      assert.equal(ok.code, 0);
      assert.deepEqual(JSON.parse(ok.stdout), { port: "4555", dir: "/tmp/imggen2-custom", desktop: null });
      const slow = await runBundledCli({ rootDir: root, args: ["hang"], env, command, timeoutMs: 300 });
      assert.equal(slow.code, null);
      assert.match(slow.error, /timed out/);
    } finally {
      // On Windows the killed "hang" child can hold the directory for a moment.
      rmSync(root, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  });

  it("gives the server child the desktop marker and a fresh boot id", () => {
    const a = desktopRuntimeEnv({ port: 1 }, { forServer: true, base: {} }) as Record<string, string>;
    const b = desktopRuntimeEnv({ port: 1 }, { forServer: true, base: {} }) as Record<string, string>;
    assert.equal(a.IMGGEN2_DESKTOP, "1");
    assert.equal(a.IMGGEN2_STRICT_PORT, "1");
    assert.match(a.IMGGEN2_BOOT_ID, /^[0-9a-f-]{36}$/);
    assert.notEqual(a.IMGGEN2_BOOT_ID, b.IMGGEN2_BOOT_ID);
  });

  it("hands the MPW update switch of its own environment on to the server, and the config folder the saved one is read from", () => {
    // Nothing in between drops it: the server reads IMGGEN2_MPW_AUTO_UPDATE first, then mpw.autoUpdate in that folder's config.json.
    for (const value of ["0", "1"]) {
      const env = desktopRuntimeEnv({ port: 1, configDir: "/tmp/imggen2-custom" }, { forServer: true, base: { IMGGEN2_MPW_AUTO_UPDATE: value } }) as Record<string, string>;
      assert.deepEqual([env.IMGGEN2_MPW_AUTO_UPDATE, env.IMGGEN2_CONFIG_DIR], [value, "/tmp/imggen2-custom"]);
    }
    // Unset stays unset, so the saved setting and the default of the build decide.
    assert.equal("IMGGEN2_MPW_AUTO_UPDATE" in desktopRuntimeEnv({ port: 1 }, { forServer: true, base: {} }), false);
  });

  it("opens development features only on the development edition, on loopback, with the switch on", () => {
    const env = (settings: object, edition?: string, base: Record<string, string> = {}) =>
      desktopRuntimeEnv({ port: 1, ...settings }, { base, edition }) as Record<string, string | undefined>;
    const dev = (e: Record<string, string | undefined>) => [e.IMGGEN2_PRODUCT_BOUNDARY, e.IMGGEN2_KIE_DEVELOPMENT];
    assert.deepEqual(dev(env({}, "development", { IMGGEN2_PRODUCT_BOUNDARY: "1" })), [undefined, "1"]);
    assert.deepEqual(dev(env({ developmentFeatures: false }, "development")), ["1", undefined]);
    // Phone access binds the LAN: the whole development boundary closes, not only the keys.
    assert.deepEqual(dev(env({ phoneAccess: true, phoneToken: "a".repeat(32) }, "development")), ["1", undefined]);
    // A product edition drops the stray development-key flag and ignores the switch.
    assert.deepEqual(dev(env({}, "product", { IMGGEN2_KIE_DEVELOPMENT: "1" })), [undefined, undefined]);
    assert.deepEqual(dev(env({}, undefined)), [undefined, undefined]);
  });

  it("reports a synchronous spawn failure instead of hanging", async () => {
    const result = await runBundledCli({ rootDir: "/nowhere", args: [], env: {}, command: { bin: "x", env: {} }, spawnFn: (() => { throw new Error("EACCES"); }) as never });
    assert.equal(result.code, null);
    assert.match(result.error, /EACCES/);
  });
});
