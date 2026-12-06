import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import express from "express";
import { bestBatchIndex, bestPresetsForDate, categoryForPreset, curateFeed, FEED_CURATION, groupsOf } from "../lib/presetFeed/curation.js";
import { DirectoryFeedSource } from "../lib/presetFeed/feedSource.js";
import { sliceFeed } from "../lib/presetFeed/feedQuery.js";
import { registerPresetFeedRoutes } from "../routes/presetFeed.js";
import { PRESET_FEED_SCHEMA, type PresetFeed, type PresetFeedItem, type PresetFeedPage } from "../shared/preset/feedTypes.js";

function item(id: string, title = id, family = "front-camera selfie", publishedAt = "2026-10-28T03:00:00.000Z"): PresetFeedItem {
  return {
    id, title, family, publishedAt, date: "2026-10-28", slot: "lunch",
    cover: "thumbs/a.webp", images: ["thumbs/a.webp"], prompt: `style ${id}`, aspect: "4:5",
    modelLabel: "Test", source: { kind: "threads" },
  };
}

const feed = (presets: readonly PresetFeedItem[]): PresetFeed => ({
  schema: PRESET_FEED_SCHEMA, feedVersion: "0123456789abcdef", generatedAt: "2026-10-28T05:00:00.000Z", presets,
});

test("curation excludes all policy ids before title deduplication and keeps lunch", () => {
  // Given
  const source = feed([
    ...FEED_CURATION.exclude.map((id) => item(id, id.endsWith("lunchclaude") ? "same" : id)),
    item("2026-10-28-lunch", "same"),
    item("older", "same", "night snap", "2026-10-27T00:00:00.000Z"),
  ]);
  // When
  const curated = curateFeed(source);
  // Then
  assert.deepEqual(curated.presets.map((preset) => preset.id), ["2026-10-28-lunch"]);
  assert.equal(source.presets.length, 15);
  assert.deepEqual(curateFeed(curated), curated);
});

test("future exact-title duplicates keep the first in normal order, including id ties", () => {
  // Given
  const source = feed([
    item("old", "exact", "portrait", "2026-10-01T00:00:00.000Z"),
    item("a", "exact"), item("z", "exact"), item("different-case", "Exact"),
  ]);
  // When
  const curated = curateFeed(source);
  // Then
  assert.deepEqual(curated.presets.map((preset) => preset.id), ["z", "different-case"]);
});

test("audited runs keep their curated category and the review fixes; unknown runs get a stable one by family", () => {
  // Given
  const known = [
    ["2026-11-29-lunch", "night_flash"], ["2026-11-29-morning", "beauty_profile"], ["2026-11-10-night", "daily_cafe"],
    ["2026-10-20-lunch", "street_daily"], ["2026-10-08-lunch", "street_daily"], ["2026-11-30-lunch", "daily_cafe"],
    ["2026-11-30-dinner", "concept_wedding"],
  ] as const;
  const future = [
    ["new-1", "new selfie snap", "selfie"], ["new-2", "wedding hall", "concept_wedding"], ["new-3", "night neon", "night_flash"],
    ["new-4", "coastal vacation", "travel_outdoor"], ["new-5", "glossy beauty", "beauty_profile"], ["new-6", "window cafe", "daily_cafe"],
    ["new-7", "street snap", "street_daily"],
  ] as const;
  // When / Then
  for (const [id, category] of known) assert.equal(categoryForPreset({ id, family: "unrelated" }), category);
  for (const [id, family, category] of future) assert.equal(categoryForPreset({ id, family }), category);
  const unknown = categoryForPreset({ id: "2027-01-01-lunch", family: "something else" });
  assert.equal(categoryForPreset({ id: "2027-01-01-lunch", family: "something else" }), unknown);
});

test("the Best 10 is one batch of ten, chosen by the KST week and rotating every Monday 00:00", () => {
  // Given
  const ids = FEED_CURATION.best.flat();
  const items = [...ids, "not-best"].map((id) => item(id));
  const monday = Date.parse("2026-11-30T00:00:00+09:00");
  const week = 7 * 24 * 60 * 60 * 1000;
  // When
  const batch = (nowMs: number) => bestPresetsForDate(items, nowMs).map((entry) => entry.id);
  // Then
  assert.equal(ids.length, 30);
  assert.equal(new Set(ids).size, 30);
  assert.deepEqual(batch(monday), FEED_CURATION.best[bestBatchIndex(monday)]);
  assert.equal(batch(monday).length, 10);
  assert.deepEqual(batch(monday + week - 1), batch(monday));
  assert.notDeepEqual(batch(monday + week), batch(monday));
  assert.deepEqual(batch(monday + 3 * week), batch(monday));
  assert.equal(bestBatchIndex(monday - 1), (bestBatchIndex(monday) + 2) % 3);
  assert.equal(bestPresetsForDate([item("2026-11-29-morning")], monday).length + bestPresetsForDate([item("2026-11-29-morning")], monday + week).length, 1);
});

test("group filtering, counts, pagination and search operate only on retained presets", () => {
  // Given
  const source = feed([
    item("2026-10-02-dinner", "removed", "excluded-only"),
    item("a", "a", "front-camera selfie"), item("b", "b", "night street snap"),
    item("c", "c", "wedding concept"), item("d", "d", "coastal vacation"),
    item("e", "e", "unknown"),
  ]);
  const query = { limit: 2, cursor: null, family: null, words: [] };
  const now = Date.parse("2026-12-01T09:00:00+09:00");
  // When
  const curated = curateFeed(source);
  const page = sliceFeed(source, query, (path) => path, now);
  // Then
  assert.equal(page.total, 5);
  assert.equal(page.presets.length, 2);
  assert.ok(page.nextCursor);
  assert.equal(groupsOf(curated.presets, now).reduce((sum, group) => sum + group.count, 0), 5);
  assert.equal(sliceFeed(source, { ...query, words: ["removed"] }, (path) => path, now).total, 0);
  const travel = sliceFeed(source, { ...query, family: "travel_outdoor" }, (path) => path, now);
  assert.equal(travel.total, 1);
  assert.equal(travel.presets[0]?.group, "travel_outdoor");
  assert.equal(travel.presets[0]?.family, "coastal vacation");
  assert.equal(sliceFeed(source, { ...query, family: "coastal vacation" }, (path) => path, now).total, 1);
  assert.equal(groupsOf(curateFeed(feed([item("one")])).presets, now).length, 1);
});

test("the best filter returns only the week's Best 10 and is listed first in the groups", () => {
  // Given
  const now = Date.parse("2026-12-01T09:00:00+09:00");
  const wanted = FEED_CURATION.best[bestBatchIndex(now)]!;
  const source = feed([...FEED_CURATION.best.flat(), "other"].map((id, index) => item(id, `title ${id}`, "front-camera selfie", `2026-10-28T03:${String(index).padStart(2, "0")}:00.000Z`)));
  const query = { limit: 60, cursor: null, family: "best", words: [] };
  // When
  const page = sliceFeed(source, query, (path) => path, now);
  // Then
  assert.deepEqual(page.presets.map((preset) => preset.id).sort(), [...wanted].sort());
  assert.deepEqual(groupsOf(curateFeed(source).presets, now)[0], { family: "best", count: 10 });
});

test("directory reads apply curation without altering the daily feed file", async () => {
  // Given
  const directory = await mkdtemp(join(tmpdir(), "imggen2-curation-"));
  const source = feed([item("2026-10-28-lunchclaude", "same"), item("2026-10-28-lunch", "same")]);
  await writeFile(join(directory, "feed.json"), JSON.stringify(source));
  try {
    // When
    const loaded = await new DirectoryFeedSource(directory).load();
    // Then
    assert.equal(loaded.status, "ready");
    assert.deepEqual(loaded.feed?.presets.map((preset) => preset.id), ["2026-10-28-lunch"]);
    assert.deepEqual(JSON.parse(await readFile(join(directory, "feed.json"), "utf8")), source);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("routes curate injected sources for home and search and safely refuse removed detail references", async () => {
  // Given
  const app = express();
  const source = feed([item("2026-10-28-lunchclaude", "same"), item("2026-10-28-lunch", "same")]);
  registerPresetFeedRoutes(app, { config: { presets: { feedDir: "/unused" } } }, {
    kind: "directory", load: async () => ({ status: "ready", feed: source }), thumbFile: async () => null,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/presets/feed`;
  try {
    // When
    const home: PresetFeedPage = await (await fetch(`${base}?limit=8`)).json();
    const removed = await fetch(`${base}/2026-10-28-lunchclaude`);
    // Then
    assert.equal(home.total, 1);
    assert.deepEqual(home.groups?.map((group) => group.count), [1]);
    assert.deepEqual(home.presets.map((preset) => preset.id), ["2026-10-28-lunch"]);
    assert.equal(removed.status, 404);
    assert.equal((await removed.json()).error.code, "NOT_FOUND");
    assert.equal((await fetch(`${base}/2026-10-28-lunch`)).status, 200);
    const search: PresetFeedPage = await (await fetch(`${base}?q=lunchclaude`)).json();
    assert.equal(search.total, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
