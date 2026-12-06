import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import gen from "../bin/commands/gen.js";

const bytes = Buffer.from("synthetic image bytes");
const base = "http://127.0.0.1:31999";
const flags = ["--provider", "oauth", "--model", "gpt-6-luna", "--json", "--server", base];

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cli-output-"));
  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    const url = new URL(String(input));
    assert.equal(url.origin, base);
    if (url.pathname === "/api/health") return Response.json({ app: "imggen2", ok: true });
    if (url.pathname === "/api/models") return Response.json({ lanes: { oauth: { status: "ready",
      defaults: { image: "gpt-6-luna" }, models: { image: [{ id: "gpt-6-luna" }], video: [] } } } });
    if (url.pathname.startsWith("/api/runs/")) return posts ? Response.json({ runId: "run", state: "succeeded",
      steps: [{ nodeType: "classic.generate", attempts: [{ state: "succeeded",
        result: { nodeId: "n", filename: "result.png" }, results: [{ filename: "result.png" }] }] }] }) : Response.json({}, { status: 404 });
    if (url.pathname === "/api/generate") {
      posts += 1;
      return Response.json({ images: [{ image: bytes.toString("base64"), filename: "result.png" }] });
    }
    if (url.pathname === "/generated/result.png") return new Response(bytes);
    assert.fail(`Unexpected request: ${url}`);
  });
  return { root, posts: () => posts, run: async (...args: string[]) => {
    let stdout = "";
    const originalWrite = process.stdout.write.bind(process.stdout);
    const write = t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => {
      if (typeof chunk !== "string") return originalWrite(chunk);
      stdout += chunk;
      return true;
    });
    try { await gen(["fixture", ...flags, ...args]); }
    catch (error) { if (typeof error !== "symbol") throw error; }
    finally { write.mock.restore(); }
    const code = process.exitCode ?? 0;
    process.exitCode = 0;
    return { code, result: JSON.parse(stdout) };
  } };
}

it("CLI-01: first response preserves conflicting bytes and accepts identical bytes", async (t) => {
  const f = fixture(t);
  const target = join(f.root, "mine.png");
  writeFileSync(target, "mine");
  const refused = await f.run("--new", "-o", target);
  assert.equal(readFileSync(target, "utf8"), "mine");
  assert.equal(refused.code, 6);
  assert.equal(refused.result.code, "RESULT_FILE_CONFLICT");
  writeFileSync(target, bytes);
  assert.equal((await f.run("--new", "-o", target)).code, 0);
  assert.deepEqual(readFileSync(target), bytes);
  assert.deepEqual(readdirSync(f.root), ["mine.png"]);
});

it("CLI-02: repeat keeps relative --out inside --out-dir without another generation", async (t) => {
  const f = fixture(t);
  const first = await f.run("-o", "chosen.png", "-d", "out");
  const again = await f.run("-o", "chosen.png", "-d", "out");
  assert.equal(first.code, 0);
  assert.equal(again.code, 0);
  assert.equal(first.result.images[0].path, join("out", "chosen.png"));
  assert.equal(again.result.images[0].path, join("out", "chosen.png"));
  assert.equal(again.result.deduplicated, true);
  assert.deepEqual(readFileSync(join(f.root, "out", "chosen.png")), bytes);
  assert.equal(existsSync(join(f.root, "chosen.png")), false);
  assert.equal(f.posts(), 1);
});
