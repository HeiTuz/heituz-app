import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { startClassicApp } from "./_classicApp.ts";

/**
 * `gen`, `edit` and `multimode` without --out name the stored result where the server has it. The CLI runs with another library
 * folder than the server, so a path made from the CLI's own folder would name a file that is not there.
 */
let h: Harness;
let app: Awaited<ReturnType<typeof startClassicApp>>;
let cliLibrary: string;
before(async () => { h = await startHarness("cli-server-result-path"); app = await startClassicApp(h); cliLibrary = join(h.dir, "cli-library"); });
after(async () => { await app.close(); await h.stop(); });
beforeEach(() => { h.reset(); });

interface Ran { code: number | null; stdout: string; stderr: string; json: any }

function cli(...args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--server", app.base], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: h.dir, USERPROFILE: h.dir, TMPDIR: h.dir, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
        IMGGEN2_CONFIG_DIR: join(h.dir, "cli-config"), IMGGEN2_GENERATED_DIR: cliLibrary, IMGGEN2_LOG_LEVEL: "silent", NO_COLOR: "1" },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      let parsed: any = null;
      for (const line of stdout.split("\n").reverse()) { try { parsed = JSON.parse(line); break; } catch { /* not the JSON line */ } }
      resolve({ code, stdout, stderr, json: parsed });
    });
  });
}

const target = ["--provider", "oauth", "--model", "gpt-6-luna"];
const serverLibrary = () => join(h.dir, "generated");
const inServerLibrary = (path: string) => existsSync(path) && path.startsWith(serverLibrary() + "/");

describe("a result that stays in the library is named where the server has it", () => {
  it("gen: the path exists in the server's folder and the CLI's own folder gets no copy; the repeat names the same file", async () => {
    const first = await cli("gen", "server path one", ...target, "--json", "--timeout", "30");
    assert.equal(first.code, 0, first.stdout + first.stderr);
    const path: string = first.json.images[0].path;
    assert.ok(inServerLibrary(path), path);
    assert.equal(existsSync(cliLibrary) ? readdirSync(cliLibrary).length : 0, 0, "nothing is written under the CLI's folder");
    const again = await cli("gen", "server path one", ...target, "--json", "--timeout", "30");
    assert.equal(again.json.deduplicated, true);
    assert.equal(again.json.images[0].path, path, "the repeat reports the server's file as well");
  });

  it("edit: the path exists in the server's folder", async () => {
    const source = join(h.dir, "source.png");
    writeFileSync(source, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer());
    const done = await cli("edit", source, "--prompt", "server path edit", ...target, "--json", "--timeout", "30");
    assert.equal(done.code, 0, done.stdout + done.stderr);
    assert.ok(inServerLibrary(done.json.path), done.json.path);
  });

  it("multimode: every path exists in the server's folder", async () => {
    const done = await cli("multimode", "server path stages", ...target, "-n", "2", "--json", "--timeout", "30");
    assert.equal(done.code, 0, done.stdout + done.stderr);
    assert.ok(done.json.paths.length >= 1);
    for (const path of done.json.paths) assert.ok(inServerLibrary(path), path);
  });
});
