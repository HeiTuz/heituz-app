import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { parseFeedQuery } from "../lib/presetFeed/feedQuery.js";
import { previewConfigEnvironment, previewLocalRequestAllowed } from "../lib/offlinePreview.js";
import { registerPresetFeedRoutes } from "../routes/presetFeed.js";
import { PRESET_FEED_PAGE_MAX, type PresetFeedPage } from "../shared/preset/feedTypes.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

let base: string;
let feedDir: string;
const servers: Server[] = [];

const SPECS: RunSpec[] = [
  { id: "2026-10-13-dinner", writtenAt: "2026-10-13T10:30:00+00:00", title: "밤 골목 스냅", family: "rear-flash night snap", prompt: "A rear-flash night snap on a tiled alley wall, wet pavement and a paper lantern.\n\nHard direct flash, deep shadows, fine grain and slightly cool color. Casual composition with soft highlights." },
  { id: "2026-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", title: "바위 해변", family: "coastal vacation portrait" },
  { id: "2026-10-12-dinner", writtenAt: "2026-10-12T10:30:00+00:00", title: "호숫가 피크닉", family: "coastal vacation portrait" },
  { id: "2026-10-12-lunch", writtenAt: "2026-10-12T03:30:00+00:00", title: "낡은 디카", family: "nostalgic digicam editorial" },
  { id: "2026-10-11-lunch", writtenAt: "2026-10-11T03:30:00+00:00", title: "기차 창가", family: "travel film portrait" },
];

async function listen(directory: string): Promise<string> {
  const app = express();
  registerPresetFeedRoutes(app, { config: { presets: { feedDir: directory } } });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const page = async (url: string): Promise<PresetFeedPage> => (await fetch(url)).json() as Promise<PresetFeedPage>;

before(async () => {
  base = await mkdtemp(join(tmpdir(), "imggen2-feed-routes-"));
  const source = join(base, "threads");
  await mkdir(join(source, "runs"), { recursive: true });
  for (const spec of SPECS) await writeRun(source, spec);
  feedDir = join(base, "feed");
  await exportThreadsFeed({ sourceDir: source, outDir: feedDir });
});

after(async () => {
  for (const server of servers) { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("the list answers the newest presets first, with families and addresses the renderer can load", async () => {
  const url = await listen(feedDir);
  const body = await page(`${url}/api/presets/feed`);
  assert.equal(body.ok, true);
  assert.equal(body.status, "ready");
  assert.equal(body.total, 5);
  assert.deepEqual(body.presets.map((preset) => preset.id), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-dinner", "2026-10-12-lunch", "2026-10-11-lunch"]);
  assert.match(body.feedVersion!, /^[0-9a-f]{16}$/);
  assert.deepEqual(body.families[0], { family: "coastal vacation portrait", count: 2 });
  assert.equal(body.families.length, 4);
  const first = body.presets[0]!;
  assert.match(first.cover, /^\/api\/presets\/feed\/thumb\/[0-9a-f]{16}\.webp$/);
  assert.equal(first.cover, first.images[0]);
  assert.equal(first.title, "밤 타일벽 디카 스냅");
  assert.equal(body.nextCursor, null);
});

test("a page is followed by the next one with the cursor, with no gap and no repeat", async () => {
  const url = await listen(feedDir);
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const body: PresetFeedPage = await page(`${url}/api/presets/feed?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(body.total, 5, "the total is over all pages");
    seen.push(...body.presets.map((preset) => preset.id));
    cursor = body.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen, ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-dinner", "2026-10-12-lunch", "2026-10-11-lunch"]);
});

test("a family narrows the list, and words match the title, the family and the prompt", async () => {
  const url = await listen(feedDir);
  const coastal = await page(`${url}/api/presets/feed?family=${encodeURIComponent("coastal vacation portrait")}`);
  assert.deepEqual(coastal.presets.map((preset) => preset.id), ["2026-10-13-lunch", "2026-10-12-dinner"]);
  assert.equal(coastal.families.length, 4, "the family list stays whole");
  const byTitle = await page(`${url}/api/presets/feed?q=${encodeURIComponent("기차")}`);
  assert.deepEqual(byTitle.presets.map((preset) => preset.id), ["2026-10-11-lunch"]);
  const byPrompt = await page(`${url}/api/presets/feed?q=${encodeURIComponent("LANTERN flash")}`);
  assert.deepEqual(byPrompt.presets.map((preset) => preset.id), ["2026-10-13-dinner"]);
  const byFamily = await page(`${url}/api/presets/feed?q=digicam`);
  assert.deepEqual(byFamily.presets.map((preset) => preset.id), ["2026-10-12-lunch"]);
  assert.equal((await page(`${url}/api/presets/feed?q=nothing-matches-this`)).total, 0);
});

test("a request the route cannot read is refused with a code, not guessed", async () => {
  const url = await listen(feedDir);
  for (const query of ["limit=0", "limit=abc", `limit=${PRESET_FEED_PAGE_MAX + 1}`, "limit=1.5", "cursor=garbage"]) {
    const response = await fetch(`${url}/api/presets/feed?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "INVALID_QUERY");
  }
  assert.equal(parseFeedQuery({ limit: "8" }).ok, true);
});

test("a thumbnail the feed names is served as an immutable WebP; nothing else is", async () => {
  const url = await listen(feedDir);
  const body = await page(`${url}/api/presets/feed?limit=1`);
  const response = await fetch(`${url}${body.presets[0]!.cover}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.match(response.headers.get("cache-control")!, /immutable/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await response.arrayBuffer()).byteLength > 100, true);
  await writeFile(join(feedDir, "thumbs", "ffffffffffffffff.webp"), "stray file the feed does not name");
  await writeFile(join(feedDir, "secret.webp"), "outside thumbs");
  for (const path of ["/thumb/ffffffffffffffff.webp", "/thumb/..%2Ffeed.json", "/thumb/%2e%2e%2fsecret.webp", "/thumb/feed.json", "/thumb/nothing.webp", "/thumb/a%00.webp", "/thumb/"]) {
    const refused = await fetch(`${url}/api/presets/feed${path}`);
    assert.ok([404, 400].includes(refused.status), `${path} -> ${refused.status}`);
    assert.notEqual(refused.headers.get("content-type"), "image/webp");
  }
});

test("without a feed, or with one that cannot be read, the list is empty and says why; nothing throws", async () => {
  const none = await listen(join(base, "nowhere"));
  const empty = await page(`${none}/api/presets/feed`);
  assert.deepEqual({ ok: empty.ok, status: empty.status, total: empty.total, presets: empty.presets, families: empty.families, feedVersion: empty.feedVersion }, { ok: true, status: "none", total: 0, presets: [], families: [], feedVersion: null });
  const broken = join(base, "broken");
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, "feed.json"), "{ not json");
  const invalid = await page(`${await listen(broken)}/api/presets/feed`);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.total, 0);
  await writeFile(join(broken, "feed.json"), JSON.stringify({ schema: "imggen2.presetFeed.v1", feedVersion: "0123456789abcdef", generatedAt: "2026-10-13T00:00:00.000Z", presets: [{ id: "x" }] }));
  assert.equal((await page(`${await listen(broken)}/api/presets/feed`)).status, "invalid");
  assert.equal((await fetch(`${none}/api/presets/feed/thumb/aaaaaaaaaaaaaaaa.webp`)).status, 404);
});

test("a feed folder under a dot folder (.imggen2, .offline-preview-data) still serves its thumbnails", async () => {
  const dir = join(base, ".dot", "feed");
  await exportThreadsFeed({ sourceDir: join(base, "threads"), outDir: dir });
  const url = await listen(dir);
  const body = await page(`${url}/api/presets/feed?limit=1`);
  const response = await fetch(`${url}${body.presets[0]!.cover}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
});

test("a feed that is replaced is read again on the next request", async () => {
  const dir = join(base, "replaced");
  await exportThreadsFeed({ sourceDir: join(base, "threads"), outDir: dir });
  const url = await listen(dir);
  assert.equal((await page(`${url}/api/presets/feed`)).total, 5);
  await rm(join(base, "threads", "runs", "2026-10-11-lunch"), { recursive: true });
  await exportThreadsFeed({ sourceDir: join(base, "threads"), outDir: dir });
  assert.equal((await page(`${url}/api/presets/feed`)).total, 4);
  await writeRun(join(base, "threads"), SPECS[4]!);
});

test("the offline preview lets the two reads through, nothing else under /api/presets, and keeps the feed folder", () => {
  assert.equal(previewLocalRequestAllowed("GET", "/api/presets/feed"), true);
  assert.equal(previewLocalRequestAllowed("GET", "/api/presets/feed/thumb/aaaaaaaaaaaaaaaa.webp"), true);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(previewLocalRequestAllowed(method, "/api/presets/feed"), false);
    assert.equal(previewLocalRequestAllowed(method, "/api/presets/feed/thumb/aaaaaaaaaaaaaaaa.webp"), false);
  }
  for (const path of ["/api/presets", "/api/presets/feed/thumb", "/api/presets/feed/thumb/a/b", "/api/presets/other"]) assert.equal(previewLocalRequestAllowed("GET", path), false, path);
  const root = join(import.meta.dirname, "..");
  const env = { IMGGEN2_CONFIG_DIR: join(root, ".offline-preview-data"), IMGGEN2_PRESET_FEED_DIR: "/somewhere/feed", OPENAI_API_KEY: "fake" };
  const preview = previewConfigEnvironment(env, root);
  assert.equal(preview.IMGGEN2_PRESET_FEED_DIR, "/somewhere/feed");
  assert.equal(preview.OPENAI_API_KEY, undefined);
  assert.equal("IMGGEN2_PRESET_FEED_DIR" in previewConfigEnvironment({ IMGGEN2_CONFIG_DIR: env.IMGGEN2_CONFIG_DIR }, root), false);
});
