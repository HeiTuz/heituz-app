// A settings file written by an older build may still carry the removed external-provider
// `mcp` block. Nothing reads it, nothing migrates it, and loading must not fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("a settings file with a leftover mcp block loads without error and exposes no mcp config", () => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-config-removed-"));
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify({
      mcp: { enabledProviders: ["legacy-a", "legacy-b"], tokenDir: "/nonexistent/tokens", snapshotDir: "/nonexistent/snapshots" },
    }));
    const configUrl = new URL("../config.ts", import.meta.url).href;
    const script = `const { config } = await import(${JSON.stringify(configUrl)});
      console.log(JSON.stringify({ hasMcp: "mcp" in config, port: config.server.port }));`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir, USERPROFILE: dir, IMGGEN2_CONFIG_DIR: dir, IMGGEN2_LOG_LEVEL: "silent" },
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim().split("\n").at(-1)!) as { hasMcp: boolean; port: number };
    assert.equal(result.hasMcp, false);
    assert.equal(typeof result.port, "number");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
