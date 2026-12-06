import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import express from "express";
import { config } from "../config.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { createUiStatic, negotiateUiStaticEncoding, type UiStaticCompressor, type UiStaticSettings } from "../lib/uiStaticCompression.js";
import { buildApp } from "../server.js";

type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };
type Call = (path: string, headers?: Record<string, string>, method?: string) => Promise<Reply>;

const text = (label: string, lines: number) =>
  Array.from({ length: lines }, (_, i) => `export const ${label}${i} = "${label}-${i * 7919}";\n`).join("");

const SOURCES = {
  "assets/index-AbC123.js": text("app", 4000),
  "assets/detect.worker-AbC123.js": text("worker", 400),
  "assets/index-AbC123.css": Array.from({ length: 600 }, (_, i) => `.rule-${i}{margin:${i}px;padding:${i % 7}px}\n`).join(""),
  "assets/second-AbC123.js": text("second", 3000),
  "assets/tiny-AbC123.js": "export {};\n",
  "index.html": `<!doctype html><html><head><title>fixture</title></head><body>${"<p>fixture paragraph</p>".repeat(80)}</body></html>`,
  ".secret.js": text("secret", 400),
  ".vite/manifest.json": JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ file: `chunk-${i}.js` }))),
};
const OUTSIDE = text("outside", 400);

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
}

/** Raw request: the path goes out untouched and the body comes back still encoded. */
function caller(port: number): Call {
  return (path, headers = {}, method = "GET") => new Promise<Reply>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function decode(reply: Reply): string {
  const encoding = reply.headers["content-encoding"];
  if (encoding === "br") return brotliDecompressSync(reply.body).toString("utf8");
  if (encoding === "gzip") return gunzipSync(reply.body).toString("utf8");
  return reply.body.toString("utf8");
}

/** Every header except the ones that must differ between the plain and the compressed variant. */
function comparable(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const { "content-length": _l, "content-encoding": _e, etag: _t, "accept-ranges": _r, date: _d, ...rest } = headers;
  return rest;
}

async function makeRoot(): Promise<{ rootDir: string; dist: string }> {
  const rootDir = await mkdtemp(join(tmpdir(), "imggen2-ui-compression-"));
  const dist = join(rootDir, "ui", "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await mkdir(join(dist, ".vite"), { recursive: true });
  for (const [name, source] of Object.entries(SOURCES)) await writeFile(join(dist, name), source);
  await writeFile(join(dist, "assets", "logo-AbC123.png"), Buffer.alloc(8192, 7));
  await writeFile(join(rootDir, "ui", "outside.js"), OUTSIDE);
  return { rootDir, dist };
}

const removeRoot = (rootDir: string) => rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const closeServer = (server: Server) => new Promise((resolve) => server.close(resolve));

it("Accept-Encoding negotiation honours q values, the wildcard and identity", () => {
  const cases: Array<[string | undefined, "br" | "gzip" | null]> = [
    [undefined, null], ["", null], ["identity", null], ["deflate", null],
    ["gzip, deflate, br", "br"], ["gzip, deflate", "gzip"], ["BR", "br"],
    ["br;q=0, gzip", "gzip"], ["br;q=0, gzip;q=0", null], ["br;q=0", null],
    ["gzip;q=1.0, br;q=0.5", "gzip"], ["gzip;q=0.5, br;q=0.5", "br"], ["br ; q = 0.2 , gzip;q=0.1", "br"],
    ["*", "br"], ["*;q=0", null], ["*;q=0.3, br;q=0", "gzip"], ["gzip, *;q=0", "gzip"],
    ["identity;q=1, gzip;q=0.5", null], ["identity;q=0.5, gzip;q=0.5", "gzip"], ["identity;q=0, br", "br"],
    ["br;q=abc", null], ["br;q=", null], ["br;q=7, gzip", "gzip"], [",, ,", null],
  ];
  for (const [header, expected] of cases) assert.equal(negotiateUiStaticEncoding(header), expected, `Accept-Encoding: ${header}`);
});

describe("UI static compression behind the real server wiring", () => {
  let rootDir = "";
  let dist = "";
  let server: Server;
  let call: Call;
  before(async () => {
    ({ rootDir, dist } = await makeRoot());
    server = createServer(buildApp(createTestRuntimeContext({ rootDir, config })));
    call = caller(await listen(server));
  });
  after(async () => {
    await closeServer(server);
    await removeRoot(rootDir);
  });

  it("serves br first, then gzip, and the plain file when neither is accepted", async () => {
    const path = "/assets/index-AbC123.js";
    const source = SOURCES["assets/index-AbC123.js"];
    for (const [accept, encoding] of [["gzip, deflate, br", "br"], ["gzip, deflate", "gzip"], ["br;q=0, gzip", "gzip"], ["*", "br"]] as const) {
      const reply = await call(path, { "accept-encoding": accept });
      assert.equal(reply.status, 200, accept);
      assert.equal(reply.headers["content-encoding"], encoding, accept);
      assert.equal(reply.headers["content-length"], String(reply.body.length), accept);
      assert.ok(reply.body.length < Buffer.byteLength(source) / 2, accept);
      assert.equal(decode(reply), source, accept);
      assert.equal(reply.headers.vary, "Accept-Encoding", accept);
    }
    for (const accept of [undefined, "identity", "deflate", "*;q=0", "br;q=0", "identity, gzip;q=0.5"]) {
      const reply = await call(path, accept === undefined ? {} : { "accept-encoding": accept });
      assert.equal(reply.status, 200, String(accept));
      assert.equal(reply.headers["content-encoding"], undefined, String(accept));
      assert.equal(reply.body.toString("utf8"), source, String(accept));
      assert.equal(reply.headers.vary, "Accept-Encoding", String(accept));
    }
  });

  it("compresses text assets only and leaves small or binary files alone", async () => {
    for (const name of ["assets/index-AbC123.css", "assets/detect.worker-AbC123.js", "index.html"] as const) {
      const reply = await call(`/${name}`, { "accept-encoding": "br" });
      assert.equal(reply.headers["content-encoding"], "br", name);
      assert.equal(decode(reply), SOURCES[name], name);
    }
    const root = await call("/", { "accept-encoding": "br" });
    assert.equal(root.headers["content-encoding"], "br");
    assert.equal(decode(root), SOURCES["index.html"]);
    for (const path of ["/assets/logo-AbC123.png", "/assets/tiny-AbC123.js"]) {
      const reply = await call(path, { "accept-encoding": "br, gzip" });
      assert.equal(reply.status, 200, path);
      assert.equal(reply.headers["content-encoding"], undefined, path);
      assert.equal(reply.headers.vary, undefined, path);
    }
  });

  it("sends the same headers with and without compression", async () => {
    for (const path of ["/assets/index-AbC123.js", "/assets/detect.worker-AbC123.js", "/assets/index-AbC123.css", "/index.html", "/"]) {
      const plain = await call(path);
      for (const encoding of ["br", "gzip"]) {
        const packed = await call(path, { "accept-encoding": encoding });
        assert.equal(packed.headers["content-encoding"], encoding, path);
        assert.deepEqual(comparable(packed.headers), comparable(plain.headers), `${path} ${encoding}`);
      }
      assert.ok(plain.headers["content-type"]?.includes("charset="), path);
      assert.ok(plain.headers["cache-control"], path);
    }
    const worker = await call("/assets/detect.worker-AbC123.js", { "accept-encoding": "br" });
    assert.equal(worker.headers["content-security-policy"], "connect-src 'self' data: blob:");
    const index = await call("/index.html", { "accept-encoding": "br" });
    assert.equal(index.headers["content-security-policy"], "frame-ancestors 'none'");
    assert.equal(index.headers["referrer-policy"], "no-referrer");
  });

  it("never compresses a path that leaves the root, hides behind an escape or names a dotfile", async () => {
    const paths = [
      "/../outside.js", "/assets/../../outside.js", "/assets/..%2f..%2foutside.js", "/%2e%2e/outside.js",
      "/assets/%2e%2e/%2e%2e/outside.js", "/..%5coutside.js", "/assets%5cindex-AbC123.js", "/assets%2findex-AbC123.js",
      "/assets/index-AbC123.js%00", "/assets/index-AbC123.js%00.js", "/%00/../outside.js", "/assets/%ZZ.js",
      "/.secret.js", "/.vite/manifest.json", "/assets/.hidden/x.js", "//assets/index-AbC123.js",
      "/assets", "/assets/", "/missing.js", "/assets/missing-AbC123.js",
    ];
    for (const path of paths) {
      const plain = await call(path);
      const packed = await call(path, { "accept-encoding": "br, gzip" });
      assert.equal(packed.headers["content-encoding"], undefined, path);
      assert.equal(packed.status, plain.status, path);
      assert.deepEqual(packed.body, plain.body, path);
      assert.ok(!packed.body.includes("outside-"), path);
    }
    for (const path of ["/.secret.js", "/.vite/manifest.json"]) assert.equal((await call(path, { "accept-encoding": "br" })).status, 404, path);
  });

  it("does not read through a symbolic link", async (t) => {
    if (process.platform === "win32") {
      t.skip("creating a symbolic link needs a privilege Windows runners do not grant");
      return;
    }
    await symlink(join(rootDir, "ui", "outside.js"), join(dist, "assets", "link-AbC123.js"));
    await symlink(join(dist, "assets", "second-AbC123.js"), join(dist, "assets", "inner-AbC123.js"));
    await symlink(join(rootDir, "ui"), join(dist, "up"));
    for (const path of ["/assets/link-AbC123.js", "/assets/inner-AbC123.js", "/up/outside.js", "/up/dist/assets/index-AbC123.js"]) {
      const packed = await call(path, { "accept-encoding": "br, gzip" });
      assert.equal(packed.headers["content-encoding"], undefined, path);
      assert.equal(packed.status, (await call(path)).status, path);
    }
  });

  it("answers HEAD, Range and conditional requests correctly", async () => {
    const path = "/assets/index-AbC123.js";
    const br = await call(path, { "accept-encoding": "br" });
    const gzip = await call(path, { "accept-encoding": "gzip" });
    const plain = await call(path);
    const etags = [br.headers.etag, gzip.headers.etag, plain.headers.etag];
    assert.ok(etags.every(Boolean));
    assert.equal(new Set(etags).size, 3, "each variant has its own ETag");

    const head = await call(path, { "accept-encoding": "br" }, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    const { date: _a, ...headHeaders } = head.headers;
    const { date: _b, ...getHeaders } = br.headers;
    assert.deepEqual(headHeaders, getHeaders);

    const range = await call(path, { "accept-encoding": "br", range: "bytes=0-9" });
    assert.equal(range.status, 206);
    assert.equal(range.headers["content-encoding"], undefined);
    assert.equal(range.body.toString("utf8"), SOURCES["assets/index-AbC123.js"].slice(0, 10));
    assert.equal(range.headers.vary, "Accept-Encoding");

    const fresh = await call(path, { "accept-encoding": "br", "if-none-match": br.headers.etag! });
    assert.equal(fresh.status, 304);
    assert.equal(fresh.body.length, 0);
    assert.equal(fresh.headers.etag, br.headers.etag);
    assert.equal(fresh.headers["content-encoding"], undefined);
    assert.equal(fresh.headers.vary, "Accept-Encoding");
    assert.equal(fresh.headers["cache-control"], br.headers["cache-control"]);

    for (const stale of [plain.headers.etag!, gzip.headers.etag!]) {
      const full = await call(path, { "accept-encoding": "br", "if-none-match": stale });
      assert.equal(full.status, 200, stale);
      assert.equal(full.headers["content-encoding"], "br", stale);
    }
    const plainStale = await call(path, { "if-none-match": br.headers.etag! });
    assert.equal(plainStale.status, 200);
    assert.equal(plainStale.headers["content-encoding"], undefined);
    assert.equal((await call(path, { "if-none-match": plain.headers.etag! })).status, 304);

    const post = await call(path, { "accept-encoding": "br" }, "POST");
    assert.equal(post.headers["content-encoding"], undefined);
    assert.equal(post.status, (await call(path, {}, "POST")).status);
  });

  it("drops a cached variant when the file changes", async () => {
    const file = join(dist, "index.html");
    assert.equal(decode(await call("/index.html", { "accept-encoding": "br" })), SOURCES["index.html"]);
    const longer = `${SOURCES["index.html"]}<!-- longer -->`;
    await writeFile(file, longer);
    const afterSize = await call("/index.html", { "accept-encoding": "br" });
    assert.equal(afterSize.headers["content-encoding"], "br");
    assert.equal(decode(afterSize), longer);
    // Same length, different bytes: only the modification time tells the two apart.
    const sameLength = longer.replace("longer", "shadow");
    await writeFile(file, sameLength);
    await utimes(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
    assert.equal(decode(await call("/index.html", { "accept-encoding": "br" })), sameLength);
  });
});

describe("UI static compression resources", () => {
  let rootDir = "";
  let dist = "";
  const servers: Server[] = [];
  const settings: UiStaticSettings = { ...config.uiStatic, compression: true };
  before(async () => { ({ rootDir, dist } = await makeRoot()); });
  after(async () => {
    await Promise.all(servers.map(closeServer));
    await removeRoot(rootDir);
  });

  async function start(overrides: Partial<UiStaticSettings> = {}, compress?: UiStaticCompressor, strictCsp = false) {
    const app = express();
    if (strictCsp) app.use((_req, res, next) => { res.setHeader("Content-Security-Policy", "default-src 'self'"); next(); });
    const ui = createUiStatic(dist, (res) => {
      if (!res.getHeader("Content-Security-Policy")) res.setHeader("Content-Security-Policy", "connect-src 'self'");
    }, { ...settings, ...overrides }, compress);
    app.use(...ui.handlers);
    const server = createServer(app);
    servers.push(server);
    return { call: caller(await listen(server)), stats: ui.stats };
  }

  it("compresses once when the first requests for a file arrive together", async () => {
    const { call, stats } = await start();
    const replies = await Promise.all(Array.from({ length: 8 }, () => call("/assets/index-AbC123.js", { "accept-encoding": "br" })));
    for (const reply of replies) assert.equal(decode(reply), SOURCES["assets/index-AbC123.js"]);
    assert.equal(stats().compressions, 1);
    await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
    assert.equal(stats().compressions, 1, "a later request is a cache hit");
    await call("/assets/index-AbC123.js", { "accept-encoding": "gzip" });
    assert.equal(stats().compressions, 2, "gzip is its own variant");
  });

  it("keeps the cache under its byte limit by dropping the least recently used variant", async () => {
    const probe = await start();
    const first = (await probe.call("/assets/index-AbC123.js", { "accept-encoding": "br" })).body.length;
    const second = (await probe.call("/assets/second-AbC123.js", { "accept-encoding": "br" })).body.length;
    const limit = Math.max(first, second) + 1;
    assert.ok(first + second > limit);

    const { call, stats } = await start({ cacheMaxBytes: limit });
    await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
    assert.deepEqual(stats(), { compressions: 1, cachedBytes: first, cachedEntries: 1 });
    await call("/assets/second-AbC123.js", { "accept-encoding": "br" });
    assert.deepEqual(stats(), { compressions: 2, cachedBytes: second, cachedEntries: 1 });
    const again = await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
    assert.equal(decode(again), SOURCES["assets/index-AbC123.js"]);
    assert.deepEqual(stats(), { compressions: 3, cachedBytes: first, cachedEntries: 1 });

    // A variant that cannot be kept is not served either: the plain file goes out and the work is not repeated.
    const none = await start({ cacheMaxBytes: 1 });
    for (let round = 0; round < 3; round += 1) {
      const plain = await none.call("/assets/index-AbC123.js", { "accept-encoding": "br" });
      assert.equal(plain.headers["content-encoding"], undefined);
      assert.equal(plain.body.toString("utf8"), SOURCES["assets/index-AbC123.js"]);
      assert.equal(plain.headers.vary, "Accept-Encoding");
    }
    assert.deepEqual(none.stats(), { compressions: 1, cachedBytes: 0, cachedEntries: 1 });
  });

  it("falls back to the plain file when compression fails or does not help", async () => {
    const failing = await start({}, () => Promise.reject(new Error("fixture compression failure")));
    const bigger = await start({}, (_encoding, source) => Promise.resolve(Buffer.concat([source, source])));
    for (const { call } of [failing, bigger]) {
      const reply = await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
      assert.equal(reply.status, 200);
      assert.equal(reply.headers["content-encoding"], undefined);
      assert.equal(reply.body.toString("utf8"), SOURCES["assets/index-AbC123.js"]);
      assert.equal(reply.headers.vary, "Accept-Encoding");
    }
  });

  it("skips files outside the configured size window", async () => {
    const size = Buffer.byteLength(SOURCES["assets/index-AbC123.js"]);
    for (const overrides of [{ minBytes: size + 1 }, { maxSourceBytes: size - 1 }]) {
      const { call, stats } = await start(overrides);
      const reply = await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
      assert.equal(reply.headers["content-encoding"], undefined);
      assert.equal(reply.headers.vary, undefined);
      assert.equal(stats().compressions, 0);
    }
  });

  it("leaves a stricter policy set earlier in place for both variants", async () => {
    const { call } = await start({}, undefined, true);
    const plain = await call("/assets/index-AbC123.js");
    const packed = await call("/assets/index-AbC123.js", { "accept-encoding": "br" });
    assert.equal(packed.headers["content-encoding"], "br");
    assert.equal(packed.headers["content-security-policy"], "default-src 'self'");
    assert.deepEqual(comparable(packed.headers), comparable(plain.headers));
  });

  it("serves everything uncompressed when switched off", async () => {
    const { call, stats } = await start({ compression: false });
    const reply = await call("/assets/index-AbC123.js", { "accept-encoding": "br, gzip" });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers["content-encoding"], undefined);
    assert.equal(reply.headers.vary, undefined);
    assert.equal(reply.body.toString("utf8"), SOURCES["assets/index-AbC123.js"]);
    assert.equal(stats().compressions, 0);
  });
});
