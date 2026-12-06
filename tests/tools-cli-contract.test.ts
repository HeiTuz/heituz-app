// WP7 (070): real CLI spawn — offline envelope + built-in tool projections.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "imggen2-tools-cli-"));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const env = { ...process.env, IMGGEN2_CONFIG_DIR: dir, IMGGEN2_DB_PATH: join(dir, "db.sqlite") };

async function cli(args: string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await run("node", ["--import", "tsx", "bin/imggen2.ts", ...args], { env, timeout: 60_000 });
    return { stdout, code: 0 };
  } catch (error) {
    const e = error as { stdout?: string; code?: number };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

test("tools list --json --offline: versioned envelope with the built-in heituz tools only", async () => {
  const { stdout, code } = await cli(["tools", "list", "--json", "--offline"]);
  assert.equal(code, 0);
  const payload = JSON.parse(stdout) as {
    ok: boolean; schemaVersion: number; catalogVersion: string; cliVersion: string; requestId: string;
    data: { tools: Array<{ id: string; namespace: string; availability: { state: string } }>; source: string };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.schemaVersion, 1);
  assert.match(payload.catalogVersion, /^sha256:/);
  assert.equal(payload.data.source, "local-catalog");
  assert.ok(payload.data.tools.length > 0);
  assert.ok(payload.data.tools.every((t) => t.namespace === "imggen2" && t.availability.state === "callable"));
  assert.ok(!/access_token|refresh_token/.test(stdout));
});

test("tools show returns a built-in contract offline and rejects ids outside the catalog", async () => {
  const shown = await cli(["tools", "show", "imggen2.web_search", "--json", "--offline"]);
  assert.equal(shown.code, 0);
  const payload = JSON.parse(shown.stdout) as { data: { tool: { id: string; inputSchema: { required: string[] } } } };
  assert.equal(payload.data.tool.id, "imggen2.web_search");
  assert.deepEqual(payload.data.tool.inputSchema.required, ["query"]);
  const unknown = await cli(["tools", "show", "mcp.example.generate", "--json", "--offline"]);
  assert.equal(unknown.code, 1);
  assert.equal((JSON.parse(unknown.stdout) as { error: { code: string } }).error.code, "unknown_tool");
});
