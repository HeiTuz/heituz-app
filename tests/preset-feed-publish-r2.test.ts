import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { FEED_CACHE_CONTROL, formatPublishReport, normalizePrefix, publishFeed, THUMB_CACHE_CONTROL, type R2Target } from "../lib/presetFeed/publishR2.js";
import { amzDateOf, sha256Hex, signV4 } from "../lib/presetFeed/sigv4.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

/**
 * The R2 upload against a fake S3 compatible host on loopback. The clock is injected (the x-amz-date is a fixed value), and nothing
 * leaves the machine: with no `--yes` the script sends nothing at all, which the fake host counts.
 */

const run = promisify(execFile);
const SECRET = "SECRET-never-printed-0123456789abcdef";
const ACCESS = "AKIATESTACCESSKEYID";
const NOW = new Date(Date.UTC(2026, 9, 14, 12, 0, 0));

let base: string;
let seq = 0;
const servers: Server[] = [];

const SPECS: RunSpec[] = [
  { id: "2026-10-13-dinner", writtenAt: "2026-10-13T10:30:00+00:00", title: "밤 골목 스냅", family: "rear-flash night snap" },
  { id: "2026-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", title: "바위 해변" },
];

before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-feed-r2-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

async function feedFolder(): Promise<string> {
  const source = join(base, `threads-${++seq}`);
  await mkdir(join(source, "runs"), { recursive: true });
  for (const spec of SPECS) await writeRun(source, spec);
  const out = join(base, `feed-${++seq}`);
  await exportThreadsFeed({ sourceDir: source, outDir: out, exclusions: [] });
  return out;
}

interface Hit { readonly method: string; readonly key: string; readonly query: string; readonly headers: IncomingMessage["headers"]; readonly body: Buffer }

/** Path-style `/<bucket>/<key>` object store: HEAD, PUT, DELETE and a paginated list. It also recomputes every signature. */
class FakeR2 {
  readonly hits: Hit[] = [];
  readonly objects = new Map<string, { body: Buffer; headers: IncomingMessage["headers"] }>();
  failPut: ((key: string) => boolean) | null = null;
  badSignatures: string[] = [];
  endpoint = "";
  async start(): Promise<this> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => this.handle(req, res, Buffer.concat(chunks)));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return this;
  }
  target(bucket = "feeds"): R2Target { return { endpoint: this.endpoint, bucket, accessKeyId: ACCESS, secretAccessKey: SECRET }; }
  private verify(req: IncomingMessage, body: Buffer): void {
    const header = String(req.headers.authorization ?? "");
    const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/auto\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(header);
    if (!match) { this.badSignatures.push(`format: ${header}`); return; }
    const signed = match[3]!.split(";");
    const headers = Object.fromEntries(signed.map((name) => [name, String(req.headers[name] ?? "")]));
    const amzDate = String(req.headers["x-amz-date"]);
    const expected = signV4({ method: req.method!, url: new URL(req.url!, `http://${req.headers.host}`), headers, payloadHash: sha256Hex(body), accessKeyId: match[1]!, secretAccessKey: SECRET, region: "auto", service: "s3", amzDate });
    if (expected.signature !== match[4] || match[1] !== ACCESS || amzDate !== "20261014T120000Z" || req.headers["x-amz-content-sha256"] !== sha256Hex(body) || !signed.includes("host") || !signed.includes("x-amz-date")) {
      this.badSignatures.push(`${req.method} ${req.url}`);
    }
  }
  private handle(req: IncomingMessage, res: import("node:http").ServerResponse, body: Buffer): void {
    const url = new URL(req.url!, "http://x");
    const [, bucket, ...rest] = url.pathname.split("/");
    const key = decodeURIComponent(rest.join("/"));
    this.hits.push({ method: req.method!, key, query: url.search, headers: req.headers, body });
    this.verify(req, body);
    if (bucket !== "feeds") { res.writeHead(404).end(); return; }
    if (req.method === "HEAD") {
      const object = this.objects.get(key);
      if (!object) res.writeHead(404).end(); else res.writeHead(200, { "Content-Length": String(object.body.length) }).end();
    } else if (req.method === "PUT") {
      if (this.failPut?.(key)) { res.writeHead(500).end("boom"); return; }
      this.objects.set(key, { body, headers: req.headers });
      res.writeHead(200).end();
    } else if (req.method === "DELETE") {
      this.objects.delete(key);
      res.writeHead(204).end();
    } else if (req.method === "GET" && key === "") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const max = Number(url.searchParams.get("max-keys"));
      const after = url.searchParams.get("continuation-token") ?? "";
      const keys = [...this.objects.keys()].filter((name) => name.startsWith(prefix) && name > after).sort();
      const page = keys.slice(0, max);
      const more = keys.length > page.length;
      res.writeHead(200, { "Content-Type": "application/xml" }).end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${page[page.length - 1]}</NextContinuationToken>` : ""}${page.map((name) => `<Contents><Key>${name}</Key></Contents>`).join("")}</ListBucketResult>`);
    } else res.writeHead(405).end();
  }
}

const publish = (dir: string, fake: FakeR2, over: Partial<Parameters<typeof publishFeed>[0]> = {}) =>
  publishFeed({ dir, prefix: "preset-feed/", prune: false, execute: true, target: fake.target(), now: () => NOW, ...over });
const puts = (fake: FakeR2): string[] => fake.hits.filter((hit) => hit.method === "PUT").map((hit) => hit.key);

test("SigV4 matches the published AWS test vector (get-vanilla)", () => {
  const url = new URL("https://example.amazonaws.com/");
  const result = signV4({ method: "GET", url, headers: { host: "example.amazonaws.com", "x-amz-date": "20150830T123600Z" }, payloadHash: sha256Hex(""),
    accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "service", amzDate: "20150830T123600Z" });
  assert.equal(result.authorization, "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  assert.equal(amzDateOf(new Date(Date.UTC(2015, 7, 30, 12, 36, 0))), "20150830T123600Z");
});

test("a dry run sends no request of any kind and needs neither credentials nor a target", async () => {
  const dir = await feedFolder();
  const fake = await new FakeR2().start();
  const report = await publishFeed({ dir, prefix: "preset-feed/", prune: true, execute: false, target: fake.target(), now: () => NOW });
  assert.equal(report.dryRun, true);
  assert.equal(report.thumbs.total, 8);
  assert.equal(report.feedUploaded, false);
  assert.equal(fake.hits.length, 0, "the host was never asked");
  const noTarget = await publishFeed({ dir, prefix: "", prune: false, execute: false });
  assert.equal(noTarget.dryRun, true);
  assert.match(formatPublishReport(report, { bucket: "feeds", prune: true }), /dry run: nothing was sent/);
});

test("the upload puts the thumbnails first and feed.json last, with signed headers and the cache headers", async () => {
  const dir = await feedFolder();
  const fake = await new FakeR2().start();
  const report = await publish(dir, fake);
  assert.deepEqual(report.thumbs, { total: 8, uploaded: 8, skipped: 0, bytesUploaded: report.thumbs.bytesUploaded });
  assert.equal(report.feedUploaded, true);
  const order = puts(fake);
  assert.equal(order.length, 9);
  assert.equal(order[8], "preset-feed/feed.json", "feed.json is the last upload");
  assert.ok(order.slice(0, 8).every((key) => /^preset-feed\/thumbs\/[A-Za-z0-9_-]+\.webp$/.test(key)));
  assert.deepEqual(fake.badSignatures, [], "every request carries a signature that verifies, with the date and payload hash headers");
  const lastHeadBeforeFirstPut = fake.hits.findIndex((hit) => hit.method === "PUT");
  assert.ok(fake.hits.slice(0, lastHeadBeforeFirstPut).every((hit) => hit.method === "HEAD"), "each thumbnail is looked up before it is put");
  const feedPut = fake.objects.get("preset-feed/feed.json")!;
  assert.equal(feedPut.headers["cache-control"], FEED_CACHE_CONTROL);
  assert.equal(feedPut.headers["content-type"], "application/json; charset=utf-8");
  assert.match(FEED_CACHE_CONTROL, /max-age=300$/);
  const thumb = fake.objects.get(order[0]!)!;
  assert.equal(thumb.headers["cache-control"], THUMB_CACHE_CONTROL);
  assert.match(THUMB_CACHE_CONTROL, /immutable/);
  assert.equal(thumb.headers["content-type"], "image/webp");
  assert.equal(thumb.body.toString("latin1", 8, 12), "WEBP");
  for (const hit of fake.hits) assert.equal(JSON.stringify(hit.headers).includes(SECRET), false, "the secret key is never sent");
});

test("a thumbnail already on the bucket with the same size is skipped; one with another size is put again", async () => {
  const dir = await feedFolder();
  const fake = await new FakeR2().start();
  await publish(dir, fake);
  const thumbKeys = [...fake.objects.keys()].filter((key) => key.includes("/thumbs/")).sort();
  fake.objects.set(thumbKeys[0]!, { body: Buffer.from("short"), headers: {} });
  fake.hits.length = 0;
  const again = await publish(dir, fake);
  assert.deepEqual({ uploaded: again.thumbs.uploaded, skipped: again.thumbs.skipped }, { uploaded: 1, skipped: 7 });
  assert.deepEqual(puts(fake), [thumbKeys[0]!, "preset-feed/feed.json"]);
});

test("a failed thumbnail upload stops before feed.json; running it again finishes", async () => {
  const dir = await feedFolder();
  const fake = await new FakeR2().start();
  let seen = 0;
  fake.failPut = () => ++seen === 3;
  await assert.rejects(publish(dir, fake), (error: Error) => /PUT preset-feed\/thumbs\/.+: HTTP 500/.test(error.message) && !error.message.includes(SECRET));
  assert.equal(fake.objects.has("preset-feed/feed.json"), false, "the feed is not on the bucket, so it names nothing that is missing");
  fake.failPut = null;
  const done = await publish(dir, fake);
  assert.equal(done.feedUploaded, true);
  assert.equal(done.thumbs.skipped, 2, "the two that went up before are not sent again");
  assert.equal(fake.objects.has("preset-feed/feed.json"), true);
});

test("prune is off by default; with it, thumbnails the feed no longer names go, after the feed, and nothing else is touched", async () => {
  const dir = await feedFolder();
  const fake = await new FakeR2().start();
  for (const key of ["preset-feed/thumbs/aaaaaaaaaaaaaaaa.webp", "preset-feed/thumbs/bbbbbbbbbbbbbbbb.webp", "preset-feed/thumbs/cccccccccccccccc.webp", "preset-feed/notes.txt", "other/thumbs/dddddddddddddddd.webp"]) {
    fake.objects.set(key, { body: Buffer.from("old"), headers: {} });
  }
  const plain = await publish(dir, fake);
  assert.equal(plain.pruned, null);
  assert.equal(fake.hits.some((hit) => hit.method === "DELETE" || (hit.method === "GET")), false, "no list and no delete without --prune");
  assert.equal(fake.objects.has("preset-feed/thumbs/aaaaaaaaaaaaaaaa.webp"), true);

  fake.hits.length = 0;
  const pruned = await publish(dir, fake, { prune: true, maxListPage: 2 });
  assert.equal(pruned.pruned, 3);
  assert.ok(fake.hits.filter((hit) => hit.method === "GET").length >= 4, "the list is followed across pages (8 + 3 keys, 2 per page)");
  const lastPut = fake.hits.map((hit) => hit.method).lastIndexOf("PUT");
  assert.ok(fake.hits.findIndex((hit) => hit.method === "DELETE") > lastPut, "deletes come after the feed is up");
  assert.deepEqual(fake.hits.filter((hit) => hit.method === "DELETE").map((hit) => hit.key).sort(),
    ["preset-feed/thumbs/aaaaaaaaaaaaaaaa.webp", "preset-feed/thumbs/bbbbbbbbbbbbbbbb.webp", "preset-feed/thumbs/cccccccccccccccc.webp"]);
  assert.equal(fake.objects.has("preset-feed/notes.txt"), true, "a key that is not a thumbnail stays");
  assert.equal(fake.objects.has("other/thumbs/dddddddddddddddd.webp"), true, "another prefix stays");
  assert.deepEqual(fake.badSignatures, []);
});

test("a folder that is not a valid feed, or lacks a thumbnail it names, is refused before any request", async () => {
  const fake = await new FakeR2().start();
  const broken = join(base, `broken-${++seq}`);
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, "feed.json"), "{\"schema\":\"nope\"}");
  await assert.rejects(publish(broken, fake), /not a valid feed/);
  const missing = await feedFolder();
  await rm(join(missing, "thumbs"), { recursive: true });
  await assert.rejects(publish(missing, fake), /no such file/);
  await assert.rejects(publish(join(base, "nothing-here"), fake), /not readable/);
  await assert.rejects(publish(await feedFolder(), fake, { target: undefined }), /No bucket target/);
  assert.equal(fake.hits.length, 0);
  assert.equal(normalizePrefix("/preset-feed"), "preset-feed/");
  assert.equal(normalizePrefix(""), "");
  assert.throws(() => normalizePrefix("../x"), /does not allow/);
});

test("the command line: the dry run prints the plan and sends nothing, a real run without credentials stops naming the variables, never their values", async () => {
  const dir = await feedFolder();
  const script = join(import.meta.dirname, "..", "scripts", "presets", "publish-feed-r2.mjs");
  const env = { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "" };
  const dry = await run(process.execPath, ["--import", "tsx", script, "--dir", dir, "--prune"], { env });
  assert.match(dry.stdout, /dry run: nothing was sent/);
  assert.match(dry.stdout, /8 thumbnails/);
  await assert.rejects(run(process.execPath, ["--import", "tsx", script, "--dir", dir, "--yes"], { env: { ...env, R2_SECRET_ACCESS_KEY: SECRET } }),
    (error: { code?: number; stderr?: string }) => error.code === 1 && /R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_BUCKET/.test(error.stderr ?? "") && !(error.stderr ?? "").includes(SECRET));
  await assert.rejects(run(process.execPath, ["--import", "tsx", script], { env }), (error: { code?: number; stderr?: string }) => error.code === 2 && /usage/.test(error.stderr ?? ""));
  await assert.rejects(run(process.execPath, ["--import", "tsx", script, "--dir", dir, "--yes", "--dry-run"], { env }), (error: { code?: number }) => error.code === 2);
});
