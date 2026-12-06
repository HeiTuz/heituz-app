import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BLOCKED_HINTS, decideStartup } from "../desktop/lib/startup-decision.mjs";
import { ServerSupervisor } from "../desktop/lib/server.mjs";
import { nativeText } from "../desktop/lib/native-text.mjs";

/** Linux stage 3 (g): every blocked start carries one line that says what to do, in the app's four languages. */
const realpath = ((p: string) => p) as never;
const decide = (parsed: unknown) => decideStartup({ parsed, bundledRoot: "/app", realpath });
const LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"];

describe("blocked start hints", () => {
  it("names a hint for each way a start is blocked", () => {
    const cases: [unknown, string][] = [
      [{ ok: false, reason: "missing" }, BLOCKED_HINTS.cli],
      [null, BLOCKED_HINTS.cli],
      [{ ok: true, status: { liveness: "unknown", reason: "timeout" } }, BLOCKED_HINTS.identify],
      [{ ok: true, status: { liveness: "live", runtime: { app: "other-app" } } }, BLOCKED_HINTS.foreign],
      [{ ok: true, status: { liveness: "absent-proven", manager: { state: "unknown", reason: "launchctl failed" } } }, BLOCKED_HINTS.service],
    ];
    for (const [parsed, hint] of cases) {
      const decision = decide(parsed);
      assert.equal(decision.action, "blocked");
      assert.equal(decision.hint, hint, JSON.stringify(parsed));
      assert.ok(decision.reason.length > 0, "the English diagnosis for the log stays");
    }
    assert.equal(decide({ ok: true, status: { liveness: "absent-proven", manager: { state: "absent" } } }).hint, undefined, "a start that goes ahead has no hint");
  });

  it("has a line for every hint in all four locales", () => {
    for (const locale of LOCALES) {
      const hints = nativeText(locale).startupHints;
      assert.deepEqual(Object.keys(hints).sort(), Object.values(BLOCKED_HINTS).sort(), locale);
      for (const key of Object.values(BLOCKED_HINTS)) assert.ok(typeof hints[key] === "string" && hints[key].length > 0, `${locale}.${key}`);
    }
  });

  it("the supervisor shows the hint with the error, in the language it is handed, and drops it on the next state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "imggen2-hints-"));
    const answers = [{ code: 0, stdout: JSON.stringify({ schema: "imggen2-status/1", liveness: "live", stoppable: true, manager: { state: "absent" }, serviceOwnership: "unmanaged", runtime: { pid: 1, url: "http://127.0.0.1:1", app: "other-app" } }), stderr: "" }];
    const asked: string[] = [];
    const sup = new ServerSupervisor({
      rootDir: dir, logFile: join(dir, "server.log"), isPackaged: false, runCli: async () => answers[0]!, probe: async () => "refused",
      hintText: (key: string) => { asked.push(key); return nativeText("ko").startupHints[key]; },
    });
    try {
      await sup.start({ port: 47333, existingServer: "ask", nodeBinary: "", configDir: "", devLogging: false });
      const snap = sup.snapshot();
      assert.equal(snap.state, "error");
      assert.deepEqual(asked, [BLOCKED_HINTS.foreign]);
      assert.equal(snap.hint, nativeText("ko").startupHints.foreign);
      await sup.stop();
      assert.equal(sup.snapshot().hint, null);
    } finally {
      const stream = (sup as unknown as { logStream: { end: (cb: () => void) => void } | null }).logStream;
      if (stream) await new Promise<void>((r) => stream.end(() => r()));
      sup.dispose();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("a failing or missing hint text never breaks the error state", async () => {
    for (const hintText of [() => { throw new Error("no text"); }, undefined]) {
      const dir = mkdtempSync(join(tmpdir(), "imggen2-hints-"));
      const sup = new ServerSupervisor({ rootDir: dir, logFile: join(dir, "server.log"), isPackaged: false, runCli: async () => ({ code: 2, stdout: "not json", stderr: "" }), probe: async () => "refused", ...(hintText ? { hintText } : {}) });
      try {
        await sup.start({ port: 47333, existingServer: "ask", nodeBinary: "", configDir: "", devLogging: false });
        assert.equal(sup.snapshot().state, "error");
        assert.equal(sup.snapshot().hint, null);
      } finally {
        const stream = (sup as unknown as { logStream: { end: (cb: () => void) => void } | null }).logStream;
        if (stream) await new Promise<void>((r) => stream.end(() => r()));
        sup.dispose();
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  });
});
