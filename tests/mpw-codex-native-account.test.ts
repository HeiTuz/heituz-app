/**
 * MPW Codex readiness under the native GPT OAuth transport (observability 0046):
 * native sets `oauthReadyState = "ready"` regardless of the session file, so
 * `imggen2MpwConnected` must answer "connected" only when a readable session
 * exists — otherwise the settings card shows "Codex · 연결됨" while the user is
 * logged out. Proxy/unset transports keep their session on the external proxy,
 * so "ready" alone still counts as connected there.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { imggen2MpwConnected } from "../lib/mpw/imggen2-enhancer.ts";
import { saveChatgptTokenResponse } from "../lib/chatgptAuth.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "imggen2-mpw-codex-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
after(() => { delete process.env.IMGGEN2_CONFIG_DIR; });

function ctx(transport: "native" | "proxy") {
  return { oauthReadyState: "ready", oauthTransport: transport, config: {} } as never;
}

test("native transport with no session file: the Codex engine is not connected", () => {
  process.env.IMGGEN2_CONFIG_DIR = dir;
  assert.equal(imggen2MpwConnected(ctx("native")).codex, false);
});

test("native transport with a stored session: the Codex engine is connected", () => {
  process.env.IMGGEN2_CONFIG_DIR = dir;
  // saveChatgptTokenResponse requires an id_token that identifies a ChatGPT account.
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const idToken = `${enc({ alg: "none" })}.${enc({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } })}.sig`;
  const saved = saveChatgptTokenResponse({ access_token: "fixture-access", refresh_token: "fixture-refresh", id_token: idToken }, dir);
  assert.ok(saved.path);
  assert.equal(imggen2MpwConnected(ctx("native")).codex, true);
});

test("proxy transport ignores local session files: ready stays connected without one", () => {
  process.env.IMGGEN2_CONFIG_DIR = dir;
  assert.equal(imggen2MpwConnected(ctx("proxy")).codex, true);
});
