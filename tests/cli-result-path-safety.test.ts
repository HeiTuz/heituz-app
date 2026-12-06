import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";

/**
 * The CLI copies a stored result out of the library with the file name the server's ledger gives. That name is data, not a
 * path: a name with a separator, `..` or an absolute path must never place a file outside the directory the user chose, and a
 * result never overwrites a different file that is already there.
 */

const root = mkdtempSync(join(tmpdir(), "imggen2-cli-paths-"));
let server: Server;
let base = "";
let served = "";
const fetched: string[] = [];
const BYTES = Buffer.from("stored result bytes");

before(async () => {
  const app = express();
  app.get("/api/health", (_req, res) => res.json({ ok: true, app: "imggen2" }));
  app.get("/api/models", (_req, res) => res.json({ lanes: { oauth: { status: "ready", defaults: { image: "gpt-6-luna" },
    models: { image: [{ id: "gpt-6-luna", capabilities: { inputRoles: ["text", "image_references"] } }], video: [] } } } }));
  app.get("/api/runs/:id", (req, res) => res.json({ schema: "imggen2.run/1", runId: "run_x", requestId: req.params.id, state: "succeeded", source: "direct",
    steps: [{ nodeId: "gi-x", nodeType: "classic.generate", state: "succeeded", requestId: req.params.id, attempts: [
      { attemptId: "att_x", number: 1, state: "succeeded", result: { nodeId: "n_x", filename: served, sha256: "ab", bytes: 3 }, results: [{ nodeId: "n_x", filename: served, sha256: "ab", bytes: 3 }] }] }] }));
  app.use((req, res, next) => { if (req.path.startsWith("/generated")) { fetched.push(req.path); res.type("image/png").send(BYTES); } else next(); });
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function cli(...args: string[]): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--server", base], { cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: root, USERPROFILE: root, TMPDIR: root, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "", IMGGEN2_CONFIG_DIR: root, NO_COLOR: "1" } });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
const gen = (prompt: string, ...flags: string[]) => cli("gen", prompt, "--provider", "oauth", "--model", "gpt-6-luna", "--json", "--timeout", "20", ...flags);
const tree = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort();

describe("a stored result named by the server", () => {
  for (const bad of ["../x.png", "/tmp/x.png", "a/b.png", "..", ".", "a\\b.png", "..\\x.png", "C:\\x.png", "x\u0000.png"]) {
    it(`${JSON.stringify(bad)} is refused for --out-dir and --out, and nothing is created`, async () => {
      served = bad;
      const outer = mkdtempSync(join(root, "case-"));
      const dir = join(outer, "out");
      mkdirSync(dir);
      const before = tree(outer);
      fetched.length = 0;
      const toDir = await gen("path safety dir", "-d", dir);
      assert.equal(toDir.code, 6, toDir.stdout + toDir.stderr);
      assert.match(toDir.stderr, /not a plain file name/);
      const toFile = await gen("path safety file", "-o", join(dir, "chosen.png"));
      assert.equal(toFile.code, 6, toFile.stdout + toFile.stderr);
      assert.deepEqual(tree(outer), before, "no file was created, inside or outside the chosen directory");
      assert.equal(existsSync("/tmp/x.png") && readFileSync("/tmp/x.png").equals(BYTES), false);
      assert.deepEqual(fetched, [], "the library was not even asked for it");
    });
  }

  it("a plain name is copied into the chosen directory, and only there", async () => {
    served = "n_ok.png";
    const dir = mkdtempSync(join(root, "ok-"));
    const result = await gen("path safety ok", "-d", dir);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(tree(dir), ["n_ok.png"]);
    assert.ok(readFileSync(join(dir, "n_ok.png")).equals(BYTES));
  });

  it("never overwrites a different file; the same bytes already there are fine", async () => {
    served = "n_same.png";
    const dir = mkdtempSync(join(root, "exists-"));
    const target = join(dir, "mine.png");
    writeFileSync(target, "something else that matters");
    const refused = await gen("path safety overwrite", "-o", target);
    assert.equal(refused.code, 6, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /already exists and is a different file/);
    assert.equal(readFileSync(target, "utf8"), "something else that matters");
    writeFileSync(target, BYTES);
    const again = await gen("path safety overwrite", "-o", target);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.ok(readFileSync(target).equals(BYTES));
    // The directory form is protected the same way.
    writeFileSync(join(dir, "n_same.png"), "another file");
    const dirRefused = await gen("path safety overwrite", "-d", dir);
    assert.equal(dirRefused.code, 6);
    assert.equal(readFileSync(join(dir, "n_same.png"), "utf8"), "another file");
  });
});
