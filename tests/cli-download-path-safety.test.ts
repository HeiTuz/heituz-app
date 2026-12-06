import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { isolationEnv } from "./_isolatedEnv.ts";
import { downloadTarget, placeResultFile, ResultFileError, resultTargetIn, safeResultName } from "../bin/lib/resultFiles.ts";

/**
 * The CLI downloads results the server names in one more place than the ledger-based commands: the `video` route. The name is data, not a path. A name with a separator, `..`
 * or an absolute path must never place a file outside the directory the user chose, and a download never replaces a
 * different file that is already there.
 */

const root = mkdtempSync(join(tmpdir(), "imggen2-cli-dl-"));
const BYTES = Buffer.from("downloaded result bytes");
const BAD_NAMES = ["../x.png", "/tmp/imggen2-dl-escape.png", "a/b.png", "..", ".", "a\\b.png", "..\\x.png", "C:\\x.png"];

let server: Server;
let base = "";
let served = "";
const fetched: string[] = [];

function body(req: import("node:http").IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => resolve(raw ? JSON.parse(raw) as Record<string, unknown> : {}));
  });
}

before(async () => {
  server = createServer(async (req, res) => {
    const url = req.url ?? "";
    if (url === "/api/health") return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, app: "imggen2" }));
    if (url === "/api/models") {
      return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, lanes: {
        grok: { status: "ready", defaults: { video: "grok-imagine-video" }, models: { image: [], video: [{ id: "grok-imagine-video", capabilities: { parameters: [], inputRoles: ["text"] } }] } },
      } }));
    }
    if (url.startsWith("/api/video/generate") && req.method === "POST") {
      await body(req);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`event: done\ndata: ${JSON.stringify({ requestId: "r", filename: served, url: "/generated/stored.bin", mediaType: "video" })}\n\n`);
      return;
    }
    if (url.startsWith("/generated/")) {
      fetched.push(url);
      return void res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(BYTES);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function cli(...args: string[]): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", ...args, "--server", base, "--json"], { cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", ...isolationEnv(), HOME: root, USERPROFILE: root, TMPDIR: root, IMGGEN2_CONFIG_DIR: root,
        IMGGEN2_GENERATED_DIR: join(root, "generated"), IMGGEN2_SERVER: "", NO_COLOR: "1" } });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
const tree = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort();

const SURFACES: Array<{ label: string; argv: (dir: string) => string[] }> = [
  { label: "video on the core route", argv: (dir) => ["video", "dl safety", "--model", "grok/grok-imagine-video", "-d", dir, "--timeout", "20"] },
];

describe("resultFiles helper", () => {
  it("accepts a plain name only", () => {
    for (const bad of BAD_NAMES) assert.throws(() => safeResultName(bad), ResultFileError, bad);
    assert.throws(() => safeResultName("x\u0000.png"), ResultFileError);
    assert.throws(() => safeResultName(""), ResultFileError);
    assert.throws(() => safeResultName(undefined), ResultFileError);
    assert.throws(() => safeResultName("a".repeat(256)), ResultFileError);
    assert.equal(safeResultName("n_ok.png"), "n_ok.png");
  });

  it("puts a name exactly one level below the directory", () => {
    const dir = mkdtempSync(join(root, "t-"));
    assert.equal(resultTargetIn(dir, "n_ok.png"), join(dir, "n_ok.png"));
    for (const bad of BAD_NAMES) assert.throws(() => resultTargetIn(dir, bad), ResultFileError, bad);
  });

  it("downloadTarget prefers the explicit file, then the directory", () => {
    assert.equal(downloadTarget({ out: "/a/b.png", outDir: "/d", filename: "n.png" }), "/a/b.png");
    assert.equal(downloadTarget({ outDir: "/d", filename: "n.png" }), "/d/n.png");
    assert.equal(downloadTarget({ filename: "n.png" }), undefined);
    assert.equal(downloadTarget({ filename: "n.png", fallbackDir: "/g" }), "/g/n.png");
    assert.throws(() => downloadTarget({ outDir: "/d", filename: "../n.png" }), ResultFileError);
  });

  it("never replaces a different file; identical bytes already there are fine", async () => {
    const dir = mkdtempSync(join(root, "p-"));
    const target = join(dir, "sub", "r.bin");
    await placeResultFile(target, BYTES, "r.bin");
    await placeResultFile(target, BYTES, "r.bin");
    assert.ok(readFileSync(target).equals(BYTES));
    writeFileSync(target, "mine");
    await assert.rejects(placeResultFile(target, BYTES, "r.bin"), (error: unknown) => error instanceof ResultFileError && error.code === "RESULT_FILE_CONFLICT");
    assert.equal(readFileSync(target, "utf8"), "mine");
    assert.deepEqual(readdirSync(join(dir, "sub")), ["r.bin"], "no temporary file is left next to the result, written or refused");
  });
});

for (const surface of SURFACES) {
  describe(`${surface.label}: a result named by the server`, () => {
    for (const bad of BAD_NAMES) {
      it(`${JSON.stringify(bad)} is refused for --out-dir, with nothing created and nothing downloaded`, async () => {
        served = bad;
        const outer = mkdtempSync(join(root, "case-"));
        const dir = join(outer, "out");
        mkdirSync(dir);
        const before = tree(outer);
        fetched.length = 0;
        const result = await cli(...surface.argv(dir));
        assert.equal(result.code, 6, result.stdout + result.stderr);
        assert.deepEqual(tree(outer), before, "no file was created, inside or outside the chosen directory");
        assert.equal(existsSync("/tmp/imggen2-dl-escape.png"), false);
        assert.deepEqual(fetched, [], "the library was not even asked for it");
      });
    }

    it("a plain name is written into the chosen directory, and only there", async () => {
      served = "1780000000001_okname.bin";
      const dir = mkdtempSync(join(root, "ok-"));
      const result = await cli(...surface.argv(dir));
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.deepEqual(tree(dir), ["1780000000001_okname.bin"]);
      assert.ok(readFileSync(join(dir, "1780000000001_okname.bin")).equals(BYTES));
    });

    it("never replaces a different file that is already there", async () => {
      served = "1780000000002_exists.bin";
      const dir = mkdtempSync(join(root, "exists-"));
      writeFileSync(join(dir, served), "another file");
      const refused = await cli(...surface.argv(dir));
      assert.equal(refused.code, 6, refused.stdout + refused.stderr);
      assert.equal(readFileSync(join(dir, served), "utf8"), "another file");
      writeFileSync(join(dir, served), BYTES);
      const again = await cli(...surface.argv(dir));
      assert.equal(again.code, 0, again.stdout + again.stderr);
    });
  });
}

describe("an explicit --out file", () => {
  it("is not replaced when it holds something else (video)", async () => {
    served = "1780000000003_explicit.bin";
    const dir = mkdtempSync(join(root, "out-"));
    const target = join(dir, "mine.png");
    writeFileSync(target, "something that matters");
    const result = await cli("video", "dl safety", "--model", "grok/grok-imagine-video", "-o", target, "--timeout", "20");
    assert.equal(result.code, 6, result.stdout + result.stderr);
    assert.equal(readFileSync(target, "utf8"), "something that matters");
  });
});
