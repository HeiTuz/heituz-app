import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { GROWTH_TAG_FRAMING, framingOfGrowthTag, growthTagFraming, readGrowthTags } from "../lib/presetFeed/growthTags.js";
import { readThreadsRun } from "../lib/presetFeed/threadsRun.js";
import { PRESET_FRAMINGS, type PresetFeed } from "../shared/preset/feedTypes.js";
import { snapshotTree, writeRun, type RunSpec } from "./_presetFeedFixture.js";

/** The Threads automation's `framing` tag (state/growth/tags.json) is the last place a run's framing is looked up. */

let base: string;
let seq = 0;
before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-growth-tags-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

async function source(specs: readonly RunSpec[], tags?: unknown): Promise<string> {
  const root = join(base, `threads-${++seq}`);
  await mkdir(join(root, "runs"), { recursive: true });
  for (const spec of specs) await writeRun(root, spec);
  if (tags !== undefined) {
    await mkdir(join(root, "state", "growth"), { recursive: true });
    await writeFile(join(root, "state", "growth", "tags.json"), typeof tags === "string" ? tags : JSON.stringify(tags));
  }
  return root;
}

async function candidate(root: string, id: string, tags?: Awaited<ReturnType<typeof readGrowthTags>>) {
  const read = await readThreadsRun(join(root, "runs"), id, undefined, tags);
  assert.equal(read.ok, true, JSON.stringify(read));
  return (read as { ok: true; candidate: { framing?: unknown; people?: unknown } }).candidate;
}

test("the tag table maps the automation's words to feed framings and leaves the rest alone", () => {
  assert.deepEqual(GROWTH_TAG_FRAMING, {
    "half-body": "upper", "three-quarter": "upper", "close-up": "portrait", "face-closeup": "portrait", "정면 상반신": "upper",
  });
  for (const framing of Object.values(GROWTH_TAG_FRAMING)) assert.ok((PRESET_FRAMINGS as readonly string[]).includes(framing));
  assert.equal(framingOfGrowthTag("three-quarter"), "upper");
  assert.equal(framingOfGrowthTag("half-body"), "upper");
  assert.equal(framingOfGrowthTag(" Half-Body "), "upper", "case and edge spaces do not matter");
  assert.equal(framingOfGrowthTag("face-closeup"), "portrait");
  // Words that split between feed framings in the existing table, and words nobody mapped, give nothing.
  for (const word of ["head-shoulder", "full-body", "full-figure", "full figure", "", "wide", "__proto__", "constructor", "toString"]) {
    assert.equal(framingOfGrowthTag(word), undefined, word);
  }
  for (const value of [undefined, null, 1, {}, ["half-body"]]) assert.equal(framingOfGrowthTag(value), undefined);
  assert.equal(growthTagFraming(undefined, "x"), undefined);
  assert.equal(growthTagFraming({ x: { framing: "half-body" } }, "y"), undefined);
  assert.equal(growthTagFraming({ x: { bet: "시리즈" } }, "x"), undefined, "a run without a framing tag");
  assert.equal(growthTagFraming(Object.create({ x: { framing: "half-body" } }) as never, "x"), undefined, "inherited keys are not tags");
});

test("a tag fills a framing nothing else gives, and never overrides the run, its concept, its state or the id table", async () => {
  const tags = { "2026-12-02-morning": { framing: "three-quarter" }, "2026-12-04-morning": { framing: "half-body" }, "2026-12-01-morning": { framing: "half-body" } };
  const root = await source([
    { id: "2026-12-02-morning" },                                                  // nothing: the tag decides
    { id: "2026-12-03-morning", framing: null, people: null },                     // explicit null counts as empty
    { id: "2026-12-04-morning", conceptFraming: "full", conceptPeople: 1 },        // concept wins over the tag
    { id: "2026-12-05-morning", framing: "portrait" },                             // package wins over the tag
    { id: "2026-12-01-morning" },                                                  // listed in the id table (portrait): the table wins
    { id: "2026-12-06-morning" },                                                  // no tag at all
  ], { ...tags, "2026-12-03-morning": { framing: "three-quarter" }, "2026-12-05-morning": { framing: "half-body" } });
  const loaded = await readGrowthTags(root);
  assert.equal((await candidate(root, "2026-12-02-morning", loaded)).framing, "upper");
  assert.equal((await candidate(root, "2026-12-03-morning", loaded)).framing, "upper");
  assert.equal((await candidate(root, "2026-12-04-morning", loaded)).framing, "full");
  assert.equal((await candidate(root, "2026-12-05-morning", loaded)).framing, "portrait");
  assert.equal((await candidate(root, "2026-12-01-morning", loaded)).framing, "portrait");
  assert.equal((await candidate(root, "2026-12-06-morning", loaded)).framing, undefined);
  // Without tags the same runs behave as before.
  assert.equal((await candidate(root, "2026-12-02-morning")).framing, undefined);
  assert.equal((await candidate(root, "2026-12-03-morning")).framing, null);
});

test("an unmapped tag word is not guessed, and people is never taken from the tags", async () => {
  const root = await source([{ id: "2026-12-02-lunch" }, { id: "2026-12-03-lunch", framing: null }, { id: "2026-12-04-lunch" }],
    { "2026-12-02-lunch": { framing: "head-shoulder" }, "2026-12-03-lunch": { framing: "full-body" }, "2026-12-04-lunch": { framing: "half-body", people: "2" } });
  const loaded = await readGrowthTags(root);
  const unmapped = await candidate(root, "2026-12-02-lunch", loaded);
  assert.equal(unmapped.framing, undefined);
  assert.equal("framing" in unmapped, false);
  assert.equal((await candidate(root, "2026-12-03-lunch", loaded)).framing, null, "stays null, not a guess");
  const mapped = await candidate(root, "2026-12-04-lunch", loaded);
  assert.equal(mapped.framing, "upper");
  assert.equal(mapped.people, undefined, "a people tag is not read");
});

test("export applies the tags to the feed, leaves people empty, and does not write to the source", async () => {
  const root = await source([
    { id: "2026-12-02-morning", writtenAt: "2026-12-02T03:00:00+00:00" },
    { id: "2026-12-03-morning", writtenAt: "2026-12-03T03:00:00+00:00" },
    { id: "2026-12-04-morning", writtenAt: "2026-12-04T03:00:00+00:00" },
    { id: "2026-12-04-lunch", writtenAt: "2026-12-04T06:00:00+00:00" },
  ], {
    "2026-12-02-morning": { framing: "three-quarter", bet: "시리즈" }, "2026-12-03-morning": { framing: "three-quarter" },
    "2026-12-04-morning": { framing: "half-body" }, "2026-12-04-lunch": { framing: "head-shoulder" },
  });
  const before = await snapshotTree(root);
  const out = join(base, `feed-${++seq}`);
  const summary = await exportThreadsFeed({ sourceDir: root, outDir: out });
  assert.equal(summary.included.length, 4);
  assert.deepEqual(await snapshotTree(root), before, "the source folder is unchanged");
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8")) as PresetFeed;
  const byId = new Map(feed.presets.map((item) => [item.id, item]));
  assert.equal(byId.get("2026-12-02-morning")?.framing, "upper");
  assert.equal(byId.get("2026-12-03-morning")?.framing, "upper");
  assert.equal(byId.get("2026-12-04-morning")?.framing, "upper");
  assert.equal("framing" in byId.get("2026-12-04-lunch")!, false, "head-shoulder is not mapped");
  for (const item of feed.presets) assert.equal("people" in item, false, `${item.id} people stays empty`);
});

test("a missing tags file means no tags; a file that is not an object stops the export", async () => {
  assert.deepEqual(await readGrowthTags(await source([])), {});
  assert.deepEqual(await readGrowthTags(await source([], {})), {});
  assert.deepEqual(await readGrowthTags(await source([], { a: { framing: "half-body" }, b: "oops", c: [1] })), { a: { framing: "half-body" } });
  for (const bad of ["[]", "not json", "\"x\""]) {
    const root = await source([{ id: "2026-12-02-morning" }], bad);
    await assert.rejects(exportThreadsFeed({ sourceDir: root, outDir: join(base, `feed-${++seq}`) }), undefined, bad);
  }
});

test("R2-S2 A1: a framing the run records as null falls to the id table's framing, as people does", async () => {
  // 2026-12-01-morning is in the id table (portrait). The package says framing null: null is empty, so the table decides.
  const root = await source([
    { id: "2026-12-01-morning", framing: null, people: null },
    { id: "2026-12-01-morning-x", framing: null },   // not in the table: null stays null
  ]);
  assert.equal((await candidate(root, "2026-12-01-morning")).framing, "portrait");
  assert.equal((await candidate(root, "2026-12-01-morning-x")).framing, null);
  // The tag file is still only the last resort: the table value wins over it.
  const loaded = await readGrowthTags(await source([], { "2026-12-01-morning": { framing: "half-body" } }));
  assert.equal((await candidate(root, "2026-12-01-morning", loaded)).framing, "portrait");
});
