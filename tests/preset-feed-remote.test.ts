import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { DirectoryFeedSource } from "../lib/presetFeed/feedSource.js";
import { pinnedHttpGet } from "../lib/pinnedHttpGet.js";
import { parseFeedUrl, RemoteFeedSource, type FeedGet, type RemoteFeedSourceOptions, type Scheduler } from "../lib/presetFeed/remoteFeedSource.js";
import { registerPresetFeedRoutes, resolvePresetFeedSource } from "../routes/presetFeed.js";
import type { PresetFeedPage } from "../shared/preset/feedTypes.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

/**
 * The remote feed source against a fake host on loopback. Nothing here reaches a real network: the host is a local http server, the
 * clock and the scheduler are injected, and a refresh is called directly instead of waiting for an interval.
 */

let base: string;
let seq = 0;
const servers: Server[] = [];

const SPECS: RunSpec[] = [
  { id: "2026-10-13-dinner", writtenAt: "2026-10-13T10:30:00+00:00", title: "밤 골목 스냅", family: "rear-flash night snap" },
  { id: "2026-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", title: "바위 해변" },
  { id: "2026-10-12-lunch", writtenAt: "2026-10-12T03:30:00+00:00", title: "낡은 디카", family: "nostalgic digicam editorial" },
];
const EXTRA: RunSpec = { id: "2026-10-14-lunch", writtenAt: "2026-10-14T03:30:00+00:00", title: "새 회차", family: "travel film portrait" };

before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-feed-remote-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

async function exportInto(outDir: string, runs: readonly RunSpec[]): Promise<void> {
  const source = join(base, `threads-${++seq}`);
  await mkdir(join(source, "runs"), { recursive: true });
  for (const spec of runs) await writeRun(source, spec);
  await exportThreadsFeed({ sourceDir: source, outDir, exclusions: [] });
}

interface Hit { readonly path: string; readonly headers: IncomingMessage["headers"] }
type Handler = (req: IncomingMessage, res: ServerResponse) => boolean;

/** A host serving a feed folder under /preset-feed/ with ETag (or Last-Modified) validation; `override` can answer a path first. */
class FakeHost {
  readonly hits: Hit[] = [];
  readonly override = new Map<string, Handler>();
  lastModified = false;
  server!: Server;
  origin = "";
  constructor(readonly dir: string) {}
  async start(): Promise<this> {
    this.server = createServer((req, res) => this.handle(req, res));
    servers.push(this.server);
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  get feedUrl(): URL { return new URL(`${this.origin}/preset-feed/feed.json`); }
  thumbHits(): string[] { return this.hits.filter((hit) => hit.path.includes("/thumbs/")).map((hit) => hit.path.split("/").pop()!); }
  private handle(req: IncomingMessage, res: ServerResponse): void {
    const path = (req.url ?? "").split("?")[0]!;
    this.hits.push({ path, headers: req.headers });
    if (this.override.get(path)?.(req, res)) return;
    void this.serveFile(path, req, res);
  }
  private async serveFile(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const match = /^\/preset-feed\/(feed\.json|thumbs\/[A-Za-z0-9_-]+\.webp)$/.exec(path);
    const bytes = match ? await readFile(join(this.dir, match[1]!)).catch(() => null) : null;
    if (!bytes) { res.writeHead(404).end("no"); return; }
    const etag = `"${createHash("sha1").update(bytes).digest("hex").slice(0, 16)}"`;
    const modified = "Tue, 14 Oct 2026 00:00:00 GMT";
    const validators: Record<string, string> = this.lastModified ? { "Last-Modified": modified } : { ETag: etag };
    const fresh = this.lastModified ? req.headers["if-modified-since"] === modified : req.headers["if-none-match"] === etag;
    if (fresh) { res.writeHead(304, validators).end(); return; }
    res.writeHead(200, { ...validators, "Content-Type": match![1] === "feed.json" ? "application/json" : "image/webp" }).end(bytes);
  }
}

const loopbackGet: FeedGet = (url, headers, signal) => pinnedHttpGet({ url, addresses: [{ address: "127.0.0.1", family: 4 }] }, signal, { headers });

const LIMITS = { feedBytes: 1024 * 1024, thumbBytes: 256 * 1024, thumbsBytes: 8 * 1024 * 1024 };

interface Made {
  readonly source: RemoteFeedSource;
  readonly cacheDir: string;
  readonly localDir: string;
  readonly clock: { now: number };
}

async function makeSource(host: FakeHost | null, extra: Partial<RemoteFeedSourceOptions> = {}): Promise<Made> {
  const cacheDir = join(base, `cache-${++seq}`);
  const localDir = join(base, `local-${++seq}`);
  const clock = { now: Date.UTC(2026, 9, 14, 12, 0, 0) };
  const source = new RemoteFeedSource({
    url: host?.feedUrl ?? new URL("http://127.0.0.1:1/preset-feed/feed.json"), cacheDir, local: new DirectoryFeedSource(localDir),
    intervalMs: 6 * 60 * 60 * 1000, limits: LIMITS, get: loopbackGet, now: () => clock.now, ...extra,
  });
  return { source, cacheDir, localDir, clock };
}

async function startHost(runs: readonly RunSpec[] = SPECS): Promise<FakeHost> {
  const dir = join(base, `host-${++seq}`);
  await exportInto(dir, runs);
  return new FakeHost(dir).start();
}

const ids = async (source: RemoteFeedSource): Promise<string[]> => ((await source.load()).feed?.presets ?? []).map((preset) => preset.id);
const cached = (made: Made, name: string): Promise<string> => readFile(join(made.cacheDir, name), "utf8");
const thumbNames = async (dir: string): Promise<string[]> => (await readdir(join(dir, "thumbs")).catch(() => [] as string[])).sort();

test("the first refresh downloads the feed and only the thumbnails it names, and the app reads them from the cache", async () => {
  const host = await startHost();
  await writeFile(join(host.dir, "thumbs", "ffffffffffffffff.webp"), "a thumbnail no preset names");
  const made = await makeSource(host);
  const result = await made.source.refresh();
  assert.equal(result.status, "updated");
  assert.equal(result.thumbsDownloaded, 12);
  assert.deepEqual(await ids(made.source), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"]);
  assert.equal(await cached(made, "feed.json"), await readFile(join(host.dir, "feed.json"), "utf8"));
  const hosted = (await thumbNames(host.dir)).filter((name) => name !== "ffffffffffffffff.webp");
  assert.deepEqual(await thumbNames(made.cacheDir), hosted);
  assert.deepEqual(host.thumbHits().sort(), hosted, "each named thumbnail once, the unnamed one never");
  assert.equal(host.hits[0]!.path, "/preset-feed/feed.json", "the feed is read first");
  const first = (await made.source.load()).feed!.presets[0]!.cover;
  assert.equal(await made.source.thumbFile(first), join(made.cacheDir, first));
  assert.equal(await made.source.thumbFile("thumbs/ffffffffffffffff.webp"), null, "only what the feed names");
  const meta = JSON.parse(await cached(made, "feed.meta.json"));
  assert.equal(meta.checkedAt, new Date(made.clock.now).toISOString());
  assert.match(meta.etag, /^"/);
});

test("an unchanged feed answers 304 and nothing is downloaded again; Last-Modified works the same way", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  host.hits.length = 0;
  made.clock.now += 60_000;
  const again = await made.source.refresh();
  assert.equal(again.status, "not_modified");
  assert.deepEqual(host.hits.map((hit) => hit.path), ["/preset-feed/feed.json"]);
  assert.equal(host.hits[0]!.headers["if-none-match"], JSON.parse(await cached(made, "feed.meta.json")).etag);
  assert.equal(JSON.parse(await cached(made, "feed.meta.json")).checkedAt, new Date(made.clock.now).toISOString(), "the check is recorded");
  const dated = await startHost();
  dated.lastModified = true;
  const other = await makeSource(dated);
  await other.source.refresh();
  dated.hits.length = 0;
  assert.equal((await other.source.refresh()).status, "not_modified");
  assert.equal(dated.hits[0]!.headers["if-modified-since"], "Tue, 14 Oct 2026 00:00:00 GMT");
  assert.equal(dated.hits.length, 1);
});

test("a changed feed downloads only the new thumbnails and drops the ones it no longer names", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  const before = await thumbNames(made.cacheDir);
  await exportInto(host.dir, [...SPECS.slice(1), EXTRA]);
  host.hits.length = 0;
  const result = await made.source.refresh();
  assert.equal(result.status, "updated");
  assert.equal(result.thumbsDownloaded, 4);
  assert.equal(host.thumbHits().length, 4, "the eight thumbnails of the two runs that stayed are reused");
  assert.deepEqual(await ids(made.source), ["2026-10-14-lunch", "2026-10-13-lunch", "2026-10-12-lunch"]);
  assert.deepEqual(await thumbNames(made.cacheDir), await thumbNames(host.dir));
  assert.equal((await thumbNames(made.cacheDir)).filter((name) => !before.includes(name)).length, 4);
});

test("a feed that fails the schema is refused and the previous cache stays", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  const good = await cached(made, "feed.json");
  const parsed = JSON.parse(good);
  host.override.set("/preset-feed/feed.json", (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", ETag: '"bad"' }).end(JSON.stringify({ ...parsed, feedVersion: "0123456789abcdef", surprise: true }));
    return true;
  });
  const result = await made.source.refresh();
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /feed_invalid/);
  assert.equal(await cached(made, "feed.json"), good);
  assert.deepEqual(await ids(made.source), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"]);
  host.override.set("/preset-feed/feed.json", (_req, res) => { res.writeHead(200).end("not json {"); return true; });
  assert.equal((await made.source.refresh()).status, "failed");
  assert.equal(await cached(made, "feed.json"), good);
});

test("size limits: one thumbnail, all thumbnails together and the feed itself; a refused refresh keeps the previous cache", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  const good = await cached(made, "feed.json");
  await exportInto(host.dir, [...SPECS, EXTRA]);
  const sizes = await Promise.all((await thumbNames(host.dir)).map(async (name) => (await stat(join(host.dir, "thumbs", name))).size));
  const feedSize = (await stat(join(host.dir, "feed.json"))).size;

  const perFile = await makeSource(host, { limits: { ...LIMITS, thumbBytes: Math.max(...sizes) - 1 } });
  const first = await perFile.source.refresh();
  assert.equal(first.status, "failed");
  assert.match(first.reason ?? "", /thumb_too_large/);
  assert.deepEqual(await perFile.source.load(), { status: "none", feed: null }, "no earlier cache and no local folder: nothing to show");

  const together = await makeSource(host, { limits: { ...LIMITS, thumbsBytes: sizes.reduce((sum, size) => sum + size, 0) - 1 } });
  const second = await together.source.refresh();
  assert.equal(second.status, "failed");
  assert.match(second.reason ?? "", /thumbs_too_large/);

  const feedLimited = await makeSource(host, { limits: { ...LIMITS, feedBytes: feedSize - 1 } });
  assert.match((await feedLimited.source.refresh()).reason ?? "", /feed_too_large/);

  const limit = await made.source.refresh();
  assert.equal(limit.status, "updated", "the same host within the limits goes through");
  const exact = await makeSource(host, { limits: { feedBytes: feedSize, thumbBytes: Math.max(...sizes), thumbsBytes: sizes.reduce((sum, size) => sum + size, 0) } });
  assert.equal((await exact.source.refresh()).status, "updated", "a limit equal to the size is allowed");
  assert.notEqual(await cached(made, "feed.json"), good);
});

test("a thumbnail that is not image/webp, or not WebP bytes, or a missing one fails the refresh and leaves the old feed", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  const good = await cached(made, "feed.json");
  await exportInto(host.dir, [...SPECS, EXTRA]);
  const fresh = JSON.parse(await readFile(join(host.dir, "feed.json"), "utf8"));
  const newThumb = (fresh.presets[0].images[0] as string).split("/").pop()!;
  const path = `/preset-feed/thumbs/${newThumb}`;

  host.override.set(path, (_req, res) => { res.writeHead(200, { "Content-Type": "image/png" }).end(Buffer.from("RIFFxxxxWEBPpadding")); return true; });
  assert.match((await made.source.refresh()).reason ?? "", /thumb_type/);
  host.override.set(path, (_req, res) => { res.writeHead(200, { "Content-Type": "image/webp" }).end(Buffer.from("this is not a webp image")); return true; });
  assert.match((await made.source.refresh()).reason ?? "", /thumb_not_webp/);
  host.override.set(path, (_req, res) => { res.writeHead(404).end(); return true; });
  assert.match((await made.source.refresh()).reason ?? "", /thumb_http_404/);
  assert.equal(await cached(made, "feed.json"), good, "the old feed is still the cache");
  assert.deepEqual(await ids(made.source), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"]);
  host.override.delete(path);
  assert.equal((await made.source.refresh()).status, "updated", "once the host is right the refresh goes through");
  assert.equal((await ids(made.source))[0], "2026-10-14-lunch");
});

test("a redirect inside the same origin is followed; one to another origin is refused and that origin is never asked", async () => {
  const host = await startHost();
  const elsewhere = await startHost();
  const made = await makeSource(host);
  host.override.set("/preset-feed/feed.json", (_req, res) => { res.writeHead(302, { Location: "/moved/feed.json" }).end(); return true; });
  host.override.set("/moved/feed.json", (_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }).end(readFileSync(join(host.dir, "feed.json"))); return true; });
  assert.equal((await made.source.refresh()).status, "updated");

  const other = await makeSource(host);
  host.override.set("/preset-feed/feed.json", (_req, res) => { res.writeHead(302, { Location: `${elsewhere.origin}/preset-feed/feed.json` }).end(); return true; });
  const refused = await other.source.refresh();
  assert.equal(refused.status, "failed");
  assert.match(refused.reason ?? "", /redirect_cross_origin/);
  assert.equal(elsewhere.hits.length, 0);

  // a thumbnail may not redirect off the origin either, nor loop forever
  host.override.delete("/preset-feed/feed.json");
  host.override.delete("/moved/feed.json");
  const thumb = (JSON.parse(await readFile(join(host.dir, "feed.json"), "utf8")).presets[0].images[0] as string).split("/").pop()!;
  host.override.set(`/preset-feed/thumbs/${thumb}`, (_req, res) => { res.writeHead(307, { Location: `${elsewhere.origin}/preset-feed/thumbs/${thumb}` }).end(); return true; });
  assert.match((await (await makeSource(host)).source.refresh()).reason ?? "", /redirect_cross_origin/);
  host.override.set(`/preset-feed/thumbs/${thumb}`, (_req, res) => { res.writeHead(302, { Location: `/preset-feed/thumbs/${thumb}` }).end(); return true; });
  assert.match((await (await makeSource(host)).source.refresh()).reason ?? "", /too_many_redirects/);
  assert.equal(elsewhere.hits.length, 0);
});

test("offline: the last cache is used; without one the local folder; without that nothing to show (status none)", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  await new Promise<void>((resolve) => host.server.close(() => resolve()));
  host.server.closeAllConnections?.();
  const down = await made.source.refresh();
  assert.equal(down.status, "failed");
  assert.deepEqual(await ids(made.source), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"], "the cache answers while the host is away");
  const cover = (await made.source.load()).feed!.presets[0]!.cover;
  assert.equal(await made.source.thumbFile(cover), join(made.cacheDir, cover));

  const noCache = await makeSource(host);
  await exportInto(noCache.localDir, [EXTRA]);
  assert.equal((await noCache.source.refresh()).status, "failed");
  assert.deepEqual(await ids(noCache.source), ["2026-10-14-lunch"], "no cache: the local folder");
  const local = (await noCache.source.load()).feed!.presets[0]!.cover;
  assert.equal(await noCache.source.thumbFile(local), join(noCache.localDir, local));

  const nothing = await makeSource(host);
  assert.deepEqual(await nothing.source.load(), { status: "none", feed: null });
  assert.equal(await nothing.source.thumbFile("thumbs/0000000000000000.webp"), null);
  await assert.rejects(stat(nothing.cacheDir), "a failed first refresh leaves no cache folder behind");
});

test("once a cache exists it wins over the local folder", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await exportInto(made.localDir, [EXTRA]);
  assert.deepEqual(await ids(made.source), ["2026-10-14-lunch"], "before the first download the local folder answers");
  await made.source.refresh();
  assert.deepEqual(await ids(made.source), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"]);
});

test("the default transport only reaches public https hosts: http, loopback and private addresses are refused before any connection", async () => {
  for (const url of ["http://feed.example.com/preset-feed/feed.json", "https://127.0.0.1/preset-feed/feed.json", "https://10.1.2.3/preset-feed/feed.json",
    "https://192.168.0.9/preset-feed/feed.json", "https://169.254.169.254/latest/meta-data", "https://[::1]/preset-feed/feed.json", "https://[fd00::1]/feed.json"]) {
    const { source } = await makeSource(null, { url: new URL(url), get: undefined });
    const result = await source.refresh();
    assert.equal(result.status, "failed", url);
    assert.match(result.reason ?? "", /destination_refused/, url);
  }
  assert.deepEqual(parseFeedUrl("https://feed.example.com/preset-feed/feed.json").ok, true);
  for (const bad of ["", "http://feed.example.com/feed.json", "ftp://feed.example.com/feed.json", "https://user:pass@feed.example.com/feed.json", "not a url", "file:///etc/passwd"]) {
    assert.equal(parseFeedUrl(bad).ok, false, bad);
  }
});

test("the refresh runs once at start and then at the configured interval; overlapping calls share one run; stopping clears the timer", async () => {
  const host = await startHost();
  const ticks: { run: () => void; ms: number; cleared: boolean }[] = [];
  const scheduler: Scheduler = {
    setInterval: (run, ms) => { const tick = { run, ms, cleared: false }; ticks.push(tick); return tick; },
    clearInterval: (handle) => { (handle as { cleared: boolean }).cleared = true; },
  };
  const made = await makeSource(host, { scheduler, intervalMs: 21_600_000 });
  const stop = made.source.startRefresh();
  await made.source.refresh();
  assert.equal(host.hits.filter((hit) => hit.path.endsWith("feed.json")).length, 1, "the start refresh and an overlapping call are one request");
  assert.deepEqual(ticks.map((tick) => tick.ms), [21_600_000]);
  host.hits.length = 0;
  ticks[0]!.run();
  await made.source.refresh();
  assert.equal(host.hits.filter((hit) => hit.path.endsWith("feed.json")).length, 1, "a tick is one more check (a 304)");
  stop();
  assert.equal(ticks[0]!.cleared, true);
});

test("the routes serve the cache: the list and a thumbnail come from the downloaded copy", async () => {
  const host = await startHost();
  const made = await makeSource(host);
  await made.source.refresh();
  const app = express();
  registerPresetFeedRoutes(app, { config: { presets: { feedDir: made.localDir } } }, made.source);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.push(server);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const body = await (await fetch(`${url}/api/presets/feed`)).json() as PresetFeedPage;
  assert.equal(body.status, "ready");
  assert.equal(body.total, 3);
  const image = await fetch(`${url}${body.presets[0]!.cover}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/webp");
  assert.equal(JSON.stringify(body).includes(host.origin), false, "the renderer never sees the hosted address");
});

test("the source is chosen from the configuration: a valid https address gives the remote source, anything else the local folder", () => {
  const presets = { feedDir: "/f", feedCacheDir: "/c", feedRefreshMs: 60_000, feedMaxBytes: 1, feedThumbMaxBytes: 1, feedThumbsMaxBytes: 1 };
  assert.equal(resolvePresetFeedSource({ presets: { ...presets, feedUrl: "" } }).kind, "directory");
  assert.equal(resolvePresetFeedSource({ presets: { ...presets, feedUrl: "http://feed.example.com/feed.json" } }).kind, "directory");
  assert.equal(resolvePresetFeedSource({ presets: { ...presets, feedUrl: "https://feed.example.com/preset-feed/feed.json" } }).kind, "remote");
  assert.equal(resolvePresetFeedSource({ presets: { ...presets, feedUrl: "https://feed.example.com/preset-feed/feed.json" } }, { offline: true }).kind, "directory", "the offline preview never uses the remote source");
  assert.equal(resolvePresetFeedSource({ presets: { feedDir: "/f" } }).kind, "directory", "a configuration without the new keys still works");
});
