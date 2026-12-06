import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secureCredentialFile } from "../lib/credentialFileMode.js";
import { configureLogger } from "../lib/logger.js";
import { resolveChatgptSession } from "../lib/chatgptAuth.js";
import { loadGrokCredentials } from "../lib/xaiCredentialStore.js";
import { createCodexSessionStore } from "../lib/codexBackend/session.js";

let root: string;
let warnings: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "credential-mode-"));
  warnings = [];
  configureLogger({ sink: { warn: (line) => warnings.push(line) } });
});
afterEach(() => {
  configureLogger();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function seed(filename: string, data: unknown): string {
  const path = join(root, filename);
  writeFileSync(path, JSON.stringify(data));
  chmodSync(path, 0o644);
  chmodSync(root, 0o755);
  return path;
}

function assertRestricted(path: string): void {
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.equal(warnings.length, 1);
}

it("Grok reads its session after restricting both modes", () => {
  const path = seed("grok-auth.json", { accessToken: "fixture" });
  assert.equal(loadGrokCredentials(root)?.accessToken, "fixture");
  assertRestricted(path);
});

it("ChatGPT status restricts its own session before reading", () => {
  const path = seed("chatgpt-auth.json", { tokens: { access_token: "fixture" } });
  assert.equal(resolveChatgptSession(root)?.source, "imggen2");
  assertRestricted(path);
});

it("direct backend restricts the session before reading", async () => {
  const path = seed("chatgpt-auth.json", { tokens: { access_token: "fixture", account_id: "fixture-account" } });
  const result = await createCodexSessionStore({ configDir: root }).get({ allowRefresh: false });
  assert.equal(result.accessToken, "fixture");
  assertRestricted(path);
});

it("restricted files do not emit a warning", () => {
  const path = seed("grok-auth.json", { accessToken: "fixture" });
  chmodSync(path, 0o600);
  chmodSync(root, 0o700);
  secureCredentialFile(path);
  assert.equal(warnings.length, 0);
});

it("chmod failure stops permission checking with a typed error", () => {
  const path = seed("grok-auth.json", { accessToken: "fixture" });
  assert.throws(() => secureCredentialFile(path, {
    stat: statSync,
    chmod: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); },
  }), { code: "CREDENTIAL_FILE_PERMISSIONS", status: 500 });
  assert.equal(statSync(path).mode & 0o777, 0o644);
  assert.equal(warnings.length, 0);
});

it("a disappearance during chmod is a permission failure, not a missing session", () => {
  const path = seed("grok-auth.json", { accessToken: "fixture" });
  assert.throws(() => secureCredentialFile(path, {
    stat: statSync,
    chmod: () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); },
  }), { code: "CREDENTIAL_FILE_PERMISSIONS" });
});
