import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { curateFeed } from "../lib/presetFeed/curation.js";
import { exportPromptOverrides } from "../lib/presetFeed/exportPromptOverrides.js";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { parseFeedQuery, sliceFeed } from "../lib/presetFeed/feedQuery.js";
import { DirectoryFeedSource } from "../lib/presetFeed/feedSource.js";
import { registerPresetFeedRoutes } from "../routes/presetFeed.js";
import { parsePresetFeed } from "../shared/preset/feedSchema.js";
import { PRESET_FEED_SCHEMA, PRESET_FRAMINGS, type PresetFeed, type PresetFeedItem, type PresetFeedPage } from "../shared/preset/feedTypes.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

let base: string;
let seq = 0;
const servers: Server[] = [];

function makeItem(id: string, publishedAt: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, title: `제목 ${id}`, family: "coastal vacation portrait", date: publishedAt.slice(0, 10), slot: "lunch", publishedAt,
    cover: "thumbs/aaaaaaaaaaaaaaaa.webp", images: ["thumbs/aaaaaaaaaaaaaaaa.webp"], prompt: "A bright seaside photograph.",
    aspect: "3:4", modelLabel: "Test Model", source: { kind: "threads" }, ...extra,
  };
}

function makeFeed(presets: readonly Record<string, unknown>[]): unknown {
  return { schema: PRESET_FEED_SCHEMA, feedVersion: "0123456789abcdef", generatedAt: "2026-10-13T00:00:00.000Z", presets };
}

before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-feed-tags-")); });
after(async () => {
  for (const server of servers) { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("framing and people tags parse, serialize, and stay compatible with legacy untagged items", () => {
  assert.deepEqual(PRESET_FRAMINGS, ["portrait", "upper", "full"]);
  const raw = makeFeed([
    makeItem("2026-10-15-lunch", "2026-10-15T03:00:00.000Z", { framing: "portrait", people: 1 }),
    makeItem("2026-10-14-lunch", "2026-10-14T03:00:00.000Z", { framing: "upper", people: 1 }),
    makeItem("2026-10-13-lunch", "2026-10-13T03:00:00.000Z", { framing: "full", people: 2 }),
    makeItem("2026-10-12-lunch", "2026-10-12T03:00:00.000Z", { framing: null, people: null }),
    makeItem("2026-10-11-lunch", "2026-10-11T03:00:00.000Z"),
  ]);
  const parsed = parsePresetFeed(raw);
  assert.equal(parsed.ok, true);
  const presets = (parsed as { ok: true; feed: PresetFeed }).feed.presets;
  assert.equal(presets[0]!.framing, "portrait");
  assert.equal(presets[0]!.people, 1);
  assert.equal(presets[1]!.framing, "upper");
  assert.equal(presets[2]!.framing, "full");
  assert.equal(presets[2]!.people, 2);
  assert.equal(presets[3]!.framing, null);
  assert.equal(presets[3]!.people, null);
  assert.equal("framing" in presets[4]!, false);
  assert.equal("people" in presets[4]!, false);
  assert.deepEqual(JSON.parse(JSON.stringify(presets)), (raw as { presets: unknown[] }).presets);
});

test("partial tags parse cleanly while invalid explicit framing or people values are rejected", () => {
  for (const extra of [{ framing: "portrait" }, { people: 1 }, { framing: "upper", people: null }]) {
    assert.equal(parsePresetFeed(makeFeed([makeItem("ok", "2026-10-13T03:00:00.000Z", extra)])).ok, true);
  }
  const invalid: Array<[string, Record<string, unknown>, RegExp]> = [
    ["unknown framing", { framing: "closeup", people: 1 }, /framing/],
    ["empty framing", { framing: "", people: 1 }, /framing/],
    ["numeric framing", { framing: 1, people: 1 }, /framing/],
    ["zero people", { framing: "portrait", people: 0 }, /people/],
    ["negative people", { framing: "portrait", people: -1 }, /people/],
    ["fractional people", { framing: "portrait", people: 1.5 }, /people/],
    ["string people", { framing: "portrait", people: "2" }, /people/],
  ];
  for (const [name, extra, pattern] of invalid) {
    const result = parsePresetFeed(makeFeed([makeItem("bad", "2026-10-13T03:00:00.000Z", extra)]));
    assert.equal(result.ok, false, name);
    assert.match((result as { error: string }).error, pattern, name);
  }
});

test("export preserves framing and people from source metadata, omits absent tags, and rejects invalid runs", async () => {
  const source = join(base, `threads-${++seq}`);
  const out = join(base, `feed-${++seq}`);
  await mkdir(join(source, "runs"), { recursive: true });
  const specs: RunSpec[] = [
    { id: "2026-10-15-lunch", writtenAt: "2026-10-15T03:30:00+00:00", title: "패키지 우선", framing: "full", people: 2, conceptFraming: "portrait", conceptPeople: 1 },
    { id: "2026-10-14-lunch", writtenAt: "2026-10-14T03:30:00+00:00", title: "컨셉 메타", conceptFraming: "upper", conceptPeople: 1 },
    // An explicit null is "no value": it falls through to the id table, so the run that must stay null is one the table does not list.
    { id: "2099-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", title: "명시 널", framing: null, people: null },
    { id: "2026-10-12-lunch", writtenAt: "2026-10-12T03:30:00+00:00", title: "태그 없음" },
    { id: "2026-10-11-lunch", writtenAt: "2026-10-11T03:30:00+00:00", title: "잘못된 구도", framing: "wide", people: 1 },
    { id: "2026-10-10-lunch", writtenAt: "2026-10-10T03:30:00+00:00", title: "잘못된 인원", framing: "portrait", people: 0 },
  ];
  for (const spec of specs) await writeRun(source, spec);

  const summary = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.deepEqual(summary.included, ["2026-10-15-lunch", "2026-10-14-lunch", "2099-10-13-lunch", "2026-10-12-lunch"]);
  assert.deepEqual(summary.excluded.map((entry) => [entry.id, entry.reason]), [
    ["2026-10-10-lunch", "invalid_item"],
    ["2026-10-11-lunch", "invalid_item"],
  ]);

  const rawJson = JSON.parse(await readFile(join(out, "feed.json"), "utf8")) as PresetFeed;
  const byId = new Map(rawJson.presets.map((item) => [item.id, item]));
  assert.equal(byId.get("2026-10-15-lunch")?.framing, "full");
  assert.equal(byId.get("2026-10-15-lunch")?.people, 2);
  assert.equal(byId.get("2026-10-14-lunch")?.framing, "upper");
  assert.equal(byId.get("2026-10-14-lunch")?.people, 1);
  assert.equal(byId.get("2099-10-13-lunch")?.framing, null);
  assert.equal(byId.get("2099-10-13-lunch")?.people, null);
  assert.equal("framing" in byId.get("2026-10-12-lunch")!, false);
  assert.equal("people" in byId.get("2026-10-12-lunch")!, false);

  const prompts = join(base, `prompts-${++seq}`);
  const derived = join(base, `derived-${++seq}`);
  await mkdir(prompts, { recursive: true });
  await writeFile(join(prompts, "2026-10-15-lunch.txt"), "Updated prompt for full framing.\n");
  await exportPromptOverrides({ baseDir: out, promptsDir: prompts, outDir: derived });
  const overridden = (await new DirectoryFeedSource(derived).load()).feed!.presets.find((item) => item.id === "2026-10-15-lunch")!;
  assert.equal(overridden.framing, "full");
  assert.equal(overridden.people, 2);
});

test("curation, feedQuery, and HTTP routes keep tagged, group, and legacy untagged presets intact", async () => {
  const dir = join(base, `route-feed-${++seq}`);
  await mkdir(dir, { recursive: true });
  const feed: PresetFeed = makeFeed([
    makeItem("2026-10-15-lunch", "2026-10-15T03:00:00.000Z", { framing: "portrait", people: 1 }),
    makeItem("2026-10-14-lunch", "2026-10-14T03:00:00.000Z", { framing: "full", people: 2 }),
    makeItem("2026-10-13-lunch", "2026-10-13T03:00:00.000Z"),
  ]) as PresetFeed;
  await writeFile(join(dir, "feed.json"), JSON.stringify(feed));

  const curated = curateFeed(feed);
  assert.equal(curated.presets.length, 3);
  const parsedQuery = parseFeedQuery({});
  assert.equal(parsedQuery.ok, true);
  if (!parsedQuery.ok) return;
  const sliced = sliceFeed(feed, parsedQuery.query, (path) => path);
  assert.equal(sliced.presets[0]!.framing, "portrait");
  assert.equal(sliced.presets[1]!.people, 2);
  assert.equal("framing" in sliced.presets[2]!, false);

  const app = express();
  registerPresetFeedRoutes(app, { config: { presets: { feedDir: dir } } });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.push(server);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const page = await (await fetch(`${origin}/api/presets/feed`)).json() as PresetFeedPage;
  assert.equal(page.total, 3);
  assert.deepEqual(
    page.presets.map((item) => ({ id: item.id, framing: item.framing ?? null, people: item.people ?? null })),
    [
      { id: "2026-10-15-lunch", framing: "portrait", people: 1 },
      { id: "2026-10-14-lunch", framing: "full", people: 2 },
      { id: "2026-10-13-lunch", framing: null, people: null },
    ],
  );
  const detail = await (await fetch(`${origin}/api/presets/feed/2026-10-14-lunch`)).json() as { ok: boolean; preset: PresetFeedItem };
  assert.equal(detail.ok, true);
  assert.equal(detail.preset.framing, "full");
  assert.equal(detail.preset.people, 2);
});
