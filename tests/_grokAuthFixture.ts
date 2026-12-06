import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Seeds an isolated config dir with HeiTuz's own grok-auth.json so the grok lane resolves an OAuth
 * bearer without touching the developer's real session. Pass the returned configDir as
 * `grokAuthConfigDir` on the runtime context.
 */
export const GROK_FIXTURE_TOKEN = "grok-oauth-fixture-token";
/** The Authorization header every seeded OAuth (`grok`) lane fixture must send. */
export const GROK_FIXTURE_BEARER = `Bearer ${GROK_FIXTURE_TOKEN}`;

export function seedGrokAuth(options: {
  accessToken?: string; refreshToken?: string; expiresAt?: number; configDir?: string;
} = {}): { configDir: string; accessToken: string; bearer: string; cleanup: () => void } {
  const configDir = options.configDir ?? mkdtempSync(join(tmpdir(), "imggen2-grok-auth-"));
  const accessToken = options.accessToken ?? GROK_FIXTURE_TOKEN;
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(configDir, "grok-auth.json"), JSON.stringify({
    accessToken,
    refreshToken: options.refreshToken ?? "grok-oauth-fixture-refresh",
    expiresAt: options.expiresAt ?? Date.now() + 60 * 60 * 1000,
    tokenEndpoint: "https://auth.x.ai/oauth2/token",
  }, null, 2), { mode: 0o600 });
  return {
    configDir, accessToken, bearer: `Bearer ${accessToken}`,
    cleanup: () => rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
