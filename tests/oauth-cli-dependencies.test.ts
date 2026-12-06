import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CODEX_FILE_AUTH_CONFIG,
  codexFileLoginArgs,
  codexLoginStatus,
} from "../lib/codexDetect.js";

/** A directory holding an executable file called `codex` (an empty one: the probe is injected, nothing runs it). */
function withCodexOn(run: (dir: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "imggen2-codex-cli-"));
  try {
    const dir = join(root, "bin");
    mkdirSync(dir);
    writeFileSync(join(dir, "codex"), "#!/bin/sh\n");
    chmodSync(join(dir, "codex"), 0o755);
    run(dir);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

const notLoggedIn = () => Object.assign(new Error("Command failed"), { status: 1, stderr: "Not logged in" });

test("Codex status asks the Codex CLI the user installed, found on the user's search path", { skip: process.platform === "win32" }, () => {
  withCodexOn((dir) => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const status = codexLoginStatus(2_000, {
      dirs: [dir],
      execFileSyncImpl: (command, args) => { calls.push({ command, args }); throw notLoggedIn(); },
    });
    assert.equal(status, "unauthed");
    assert.deepEqual(calls, [{ command: join(dir, "codex"), args: ["login", "status"] }]);
  });
});

test("Codex status is authed only when the CLI itself says so, and a CLI that cannot answer is reported apart from a missing one", { skip: process.platform === "win32" }, () => {
  withCodexOn((dir) => {
    assert.equal(codexLoginStatus(2_000, { dirs: [dir], execFileSyncImpl: () => Buffer.from("Logged in using ChatGPT") }), "authed");
    const broken = Object.assign(new Error("Command failed"), { status: 1, stderr: "something else broke" });
    assert.equal(codexLoginStatus(2_000, { dirs: [dir], execFileSyncImpl: () => { throw broken; } }), "error");
  });
  const calls: string[] = [];
  assert.equal(codexLoginStatus(2_000, { dirs: [mkdtempSync(join(tmpdir(), "imggen2-empty-"))], execFileSyncImpl: (command) => { calls.push(command); } }), "missing");
  assert.deepEqual(calls, [], "no CLI on the path means nothing is run");
});

test("a Codex CLI inside the app's own tree is never the one that is asked: the app bundles none", { skip: process.platform === "win32" }, () => {
  withCodexOn((dir) => {
    const calls: string[] = [];
    const status = codexLoginStatus(2_000, {
      dirs: [dir],
      locate: { appRoots: [join(dir, "..")] },
      execFileSyncImpl: (command) => { calls.push(command); },
    });
    assert.equal(status, "missing");
    assert.deepEqual(calls, []);
  });
});

test("Codex login arguments force proxy-compatible file credential storage", () => {
  assert.equal(CODEX_FILE_AUTH_CONFIG, 'cli_auth_credentials_store="file"');
  assert.deepEqual(codexFileLoginArgs(), ["login", "-c", CODEX_FILE_AUTH_CONFIG]);
  assert.deepEqual(codexFileLoginArgs({ deviceAuth: true }), [
    "login",
    "--device-auth",
    "-c",
    CODEX_FILE_AUTH_CONFIG,
  ]);
});

test("generation admission re-syncs the proxy session file even while the proxy is ready", async () => {
  const { waitForOAuthReady } = await import("../lib/oauthProxy/runtime.js");
  let syncs = 0;
  await waitForOAuthReady({ oauthReadyState: "ready", syncOAuthProxySession: () => { syncs++; return false; } });
  assert.equal(syncs, 1);
});
