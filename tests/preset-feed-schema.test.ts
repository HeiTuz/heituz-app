import test from "node:test";
import assert from "node:assert/strict";
import { comparePresets, parsePresetFeed, THUMB_PATH } from "../shared/preset/feedSchema.js";
import { PRESET_FEED_SCHEMA, type PresetFeed, type PresetFeedItem } from "../shared/preset/feedTypes.js";

function item(id: string, publishedAt: string, extra: Partial<PresetFeedItem> = {}): PresetFeedItem {
  return {
    id, title: `제목 ${id}`, family: "coastal vacation portrait", date: publishedAt.slice(0, 10), slot: "lunch", publishedAt,
    cover: "thumbs/aaaaaaaaaaaaaaaa.webp", images: ["thumbs/aaaaaaaaaaaaaaaa.webp", "thumbs/bbbbbbbbbbbbbbbb.webp"], prompt: "A bright seaside photograph.",
    aspect: "3:4", modelLabel: "Test Model", source: { kind: "threads", permalink: "https://www.threads.com/@someone/post/abc" }, ...extra,
  };
}

function feed(presets: PresetFeedItem[], extra: Record<string, unknown> = {}): unknown {
  return { schema: PRESET_FEED_SCHEMA, feedVersion: "0123456789abcdef", generatedAt: "2026-10-13T00:00:00.000Z", presets, ...extra };
}

test("the contract name is imggen2.presetFeed.v1", () => {
  assert.equal(PRESET_FEED_SCHEMA, "imggen2.presetFeed.v1");
});

test("a valid feed parses, with or without a permalink or an aspect", () => {
  const ok = parsePresetFeed(feed([item("2026-10-13-lunch", "2026-10-13T03:00:00.000Z"), item("2026-10-12-dinner", "2026-10-12T10:00:00.000Z", { aspect: null, source: { kind: "threads" } })]));
  assert.equal(ok.ok, true);
  assert.equal((ok as { feed: PresetFeed }).feed.presets.length, 2);
  assert.equal(parsePresetFeed(feed([])).ok, true, "an empty feed is a feed");
});

test("a feed that is not the contract is refused and the error says where", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ["other schema", feed([], { schema: "imggen2.presetFeed.v2" }), /schema/],
    ["version not a digest", feed([], { feedVersion: "1" }), /feedVersion/],
    ["unknown top-level field", feed([], { extra: 1 }), /./],
    ["duplicate id", feed([item("a", "2026-10-13T03:00:00.000Z"), item("a", "2026-10-12T03:00:00.000Z")]), /duplicate id a/],
    ["no images", feed([item("a", "2026-10-13T03:00:00.000Z", { images: [], cover: "thumbs/aaaaaaaaaaaaaaaa.webp" })]), /images/],
    ["five images", feed([item("a", "2026-10-13T03:00:00.000Z", { images: Array.from({ length: 5 }, (_, n) => `thumbs/${String(n).repeat(16)}.webp`) })]), /images/],
    ["cover is not the first image", feed([item("a", "2026-10-13T03:00:00.000Z", { cover: "thumbs/bbbbbbbbbbbbbbbb.webp" })]), /cover/],
    ["publishedAt with an offset", feed([item("a", "2026-10-13T03:00:00+09:00")]), /publishedAt/],
    ["empty prompt", feed([item("a", "2026-10-13T03:00:00.000Z", { prompt: "  " })]), /prompt/],
    ["aspect not W:H", feed([item("a", "2026-10-13T03:00:00.000Z", { aspect: "wide" })]), /aspect/],
    ["permalink on another host", feed([item("a", "2026-10-13T03:00:00.000Z", { source: { kind: "threads", permalink: "https://evil.example/post/1" } })]), /permalink/],
    ["permalink over http", feed([item("a", "2026-10-13T03:00:00.000Z", { source: { kind: "threads", permalink: "http://www.threads.com/@a/post/1" } })]), /permalink/],
    ["other source kind", feed([item("a", "2026-10-13T03:00:00.000Z", { source: { kind: "instagram" } as never })]), /source/],
  ];
  for (const [name, input, message] of cases) {
    const result = parsePresetFeed(input);
    assert.equal(result.ok, false, name);
    assert.match((result as { error: string }).error, message, name);
  }
  assert.equal(parsePresetFeed("not an object").ok, false);
  assert.equal(parsePresetFeed(null).ok, false);
});

test("a thumbnail path cannot leave the thumbs folder", () => {
  for (const good of ["thumbs/aaaaaaaaaaaaaaaa.webp", "thumbs/a_b-c.png"]) assert.match(good, THUMB_PATH);
  for (const bad of ["../thumbs/a.webp", "thumbs/../a.webp", "/thumbs/a.webp", "thumbs/a/b.webp", "other/a.webp", "thumbs/a.svg", "thumbs/a b.webp", "http://x/thumbs/a.webp", "thumbs/.webp"]) {
    assert.doesNotMatch(bad, THUMB_PATH, bad);
  }
});

test("newest first by publication time, the id breaking a tie", () => {
  const a = item("2026-10-13-dinner", "2026-10-13T10:00:00.000Z");
  const b = item("2026-10-13-lunch", "2026-10-13T03:00:00.000Z");
  const c = item("2026-10-13-extra", "2026-10-13T03:00:00.000Z");
  assert.deepEqual([b, c, a].sort(comparePresets).map((entry) => entry.id), ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-13-extra"]);
  assert.equal(comparePresets(a, a), 0);
});
