import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import type { PresetFeed } from "../shared/preset/feedTypes.js";
import { pictureBytes, STYLE_PROMPT, writeHistory, writeRun } from "./_presetFeedFixture.js";

/**
 * A Threads series run (one carousel + N prompt replies) becomes one preset per card once its `series-receipt.json` says
 * `complete: true`. The runs here are made up: a fake manifest, ledger and receipt, tiny pictures, prompt files. The run's own
 * state stays `held`, as in production.
 */

const repo = join(import.meta.dirname, "..");
const RUN = "2026-12-04-dinner";
const SERIES = "2026-12-04-dinner-studio";
const sha = (value: Buffer | string): string => createHash("sha256").update(value).digest("hex");
const CARDS = [
  { title: "화이트 스튜디오", character: "Eunho 은호", framing: "portrait" },
  { title: "다크 스튜디오", character: "Taeo 태오", framing: "portrait" },
  { title: "베이지 스튜디오", character: "Seojin 서진", framing: "upper" },
  { title: "블루 스윕", character: "Kanghyun 강현", framing: "upper" },
  { title: "렘브란트 스튜디오", character: "Rian 리안", framing: "portrait" },
  { title: "세이지 드림코어 스튜디오", character: "Siwoo 시우", framing: "upper" },
] as const;
const BODY_PERMALINK = "https://www.threads.com/@heituzz/post/BODYPOST";

let base: string;
let seq = 0;
before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-series-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

interface Options {
  readonly complete?: boolean;
  readonly noReceipt?: boolean;
  readonly noManifest?: boolean;
  /** Replace the text of prompt file n (1-based) after the manifest hashed it. */
  readonly tamperPrompt?: number;
  readonly framingOf?: (order: number) => unknown;
  readonly peopleOf?: (order: number) => unknown;
  readonly brokenReceiptJson?: boolean;
}

/** A threads-daily copy with the series run; returns its root. Pictures and prompts live outside `runs/`, as the real ones do. */
async function seriesSource(options: Options = {}): Promise<string> {
  const root = join(base, `threads-${++seq}`);
  const assets = join(base, `assets-${seq}`);
  await mkdir(join(root, "series"), { recursive: true });
  const post = join(root, "runs", RUN, "post");
  await mkdir(post, { recursive: true });
  await writeFile(join(root, "runs", RUN, "state.json"), JSON.stringify({ run: RUN, date: "2026-12-04", slot: "dinner", status: "held", held: { by: "test" }, concept: { character: "Siwoo" } }));
  const images: unknown[] = [];
  const replies: unknown[] = [];
  const ledgerReplies: unknown[] = [];
  for (const [index, card] of CARDS.entries()) {
    const order = index + 1;
    await mkdir(join(assets, String(order)), { recursive: true });
    const picture = await pictureBytes(order * 31, 96, 128);
    const pictureFile = join(assets, String(order), "sample.jpg");
    await writeFile(pictureFile, picture);
    images.push({ order, path: pictureFile, sha256: sha(picture), bytes: picture.length, width: 1344, height: 1792 });
    const prompt = `${STYLE_PROMPT}\n\nLight number ${order}: a soft studio key light, a seamless backdrop and a calm expression.`;
    const promptFile = join(assets, String(order), "prompt.txt");
    await writeFile(promptFile, options.tamperPrompt === order ? `${prompt} edited` : prompt);
    replies.push({
      order, title: card.title, character: card.character,
      framing: options.framingOf ? options.framingOf(order) : card.framing, people: options.peopleOf ? options.peopleOf(order) : 1,
      image_order: order, caption: `caption ${order}`, prompt_file: promptFile, prompt_sha256: sha(prompt), prompt_bytes: Buffer.byteLength(prompt),
    });
    ledgerReplies.push({ status: "posted", remote_id: `reply-${order}`, index: order, reply_to: order === 1 ? "body-1" : `reply-${order - 1}`, at: "2026-12-04T17:05:00+09:00", attachment_sha256: sha(prompt) });
  }
  const manifestRaw = `${JSON.stringify({ schema: "threads-series/1", series_id: SERIES, run: RUN, account: "@heituzz", images, replies, model: "Seedream 5.5 fal:3:4:1.5K" }, null, 1)}\n`;
  if (!options.noManifest) await writeFile(join(root, "series", `${SERIES}.json`), manifestRaw);
  await writeFile(join(post, "series-ledger.json"), JSON.stringify({
    schema: "threads-series-ledger/1", series_id: SERIES, run: RUN, manifest_sha256: sha(manifestRaw),
    body: { status: "posted", remote_id: "body-1", at: "2026-12-04T17:00:30+09:00" }, replies: ledgerReplies,
  }));
  if (options.noReceipt) return root;
  if (options.brokenReceiptJson) { await writeFile(join(post, "series-receipt.json"), "{ not json"); return root; }
  await writeFile(join(post, "series-receipt.json"), JSON.stringify({
    run: RUN, series_id: SERIES, publisher: "threads-series", complete: options.complete !== false,
    body: { status: "posted", remote_id: "body-1" },
    replies: CARDS.map((_, index) => ({ index: index + 1, status: "posted", remote_id: `reply-${index + 1}`, reply_to: index === 0 ? "body-1" : `reply-${index}` })),
    verify: {
      body: { id: "body-1", permalink: BODY_PERMALINK, text_matches: true, children_ok: true, id_matches: true },
      replies: CARDS.map((_, index) => ({ index: index + 1, id: `reply-${index + 1}`, permalink: `https://www.threads.com/@heituzz/post/REPLY${index + 1}`, text_matches: true, attachment_matches: true, id_matches: true, parent_verified: true })),
      complete: options.complete !== false,
    },
    written_at: "2026-12-04T17:20:00+09:00",
  }));
  return root;
}

async function exportOf(root: string, name: string) {
  const out = join(base, `out-${name}-${++seq}`);
  const summary = await exportThreadsFeed({ sourceDir: root, outDir: out });
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8")) as PresetFeed;
  return { out, summary, feed };
}

test("a complete series gives one preset per card, each tagged from the manifest", async () => {
  const { summary, feed, out } = await exportOf(await seriesSource(), "complete");
  assert.equal(feed.presets.length, 6);
  assert.deepEqual(feed.presets.map((preset) => preset.id), [1, 2, 3, 4, 5, 6].map((n) => `${RUN}-${n}`), "feed order is 1..N, newest first by staggered publishedAt");
  for (const [index, card] of CARDS.entries()) {
    const preset = feed.presets[index]!;
    assert.equal(preset.id, `${RUN}-${index + 1}`);
    assert.equal(preset.title, card.title);
    assert.equal(preset.framing, card.framing);
    assert.equal(preset.people, 1);
    assert.equal(preset.images.length, 1);
    assert.equal(preset.cover, preset.images[0]);
    assert.match(preset.cover, /^thumbs\/[0-9a-f]{16}\.webp$/);
    await readFile(join(out, preset.cover));
    assert.equal(preset.source.permalink, `https://www.threads.com/@heituzz/post/REPLY${index + 1}`);
    assert.equal(preset.publishedAt, new Date(Date.parse("2026-12-04T17:00:30+09:00") - index * 1000).toISOString());
    assert.equal(preset.date, "2026-12-04");
    assert.equal(preset.slot, "dinner");
    assert.equal(preset.aspect, "3:4");
    assert.equal(preset.modelLabel, "Seedream 5.5 (KIE)");
    assert.match(preset.prompt, new RegExp(`Light number ${index + 1}:`));
  }
  assert.equal(new Set(feed.presets.map((preset) => preset.cover)).size, 6, "six different thumbnails");
  assert.deepEqual(summary.included, feed.presets.map((preset) => preset.id));

  assert.deepEqual(summary.excluded, [], "the held run is not also reported by the single-preset path");
});

test("an incomplete series, no receipt, or an unreadable receipt gives what the export gave without the series", async () => {
  const plain = await seriesSource({ noReceipt: true });
  const reference = await exportOf(plain, "reference");
  assert.equal(reference.feed.presets.length, 0);
  assert.deepEqual(reference.summary.excluded, [{ id: RUN, reason: "held" }]);
  const unreadable = await exportOf(await seriesSource({ brokenReceiptJson: true }), "unreadable");
  assert.equal(unreadable.feed.presets.length, 0);
  assert.deepEqual(unreadable.summary.excluded, reference.summary.excluded);
  assert.equal(await readFile(join(unreadable.out, "feed.json"), "utf8"), await readFile(join(reference.out, "feed.json"), "utf8"));
});

test("a receipt that is not complete though posts were made is series_invalid, not a quiet held", async () => {
  const { summary, feed, out } = await exportOf(await seriesSource({ complete: false }), "incomplete-posted");
  assert.equal(feed.presets.length, 0);
  assert.equal(summary.excluded.length, 1);
  assert.equal(summary.excluded[0]!.id, RUN);
  assert.equal(summary.excluded[0]!.reason, "series_invalid");
  assert.match(summary.excluded[0]!.detail ?? "", /not complete though posts were made/);
  const reported = await health(out, summary);
  assert.equal(reported.status, 7);
  assert.match(reported.stderr, /series_invalid/);
});

test("the same input gives the same ids and the same feed, and a second export changes nothing", async () => {
  const root = await seriesSource();
  const out = join(base, `out-twice-${++seq}`);
  const first = await exportThreadsFeed({ sourceDir: root, outDir: out });
  const firstText = await readFile(join(out, "feed.json"), "utf8");
  const second = await exportThreadsFeed({ sourceDir: root, outDir: out });
  assert.equal(first.feedWritten, true);
  assert.equal(second.feedWritten, false);
  assert.equal(second.thumbs.written, 0);
  assert.deepEqual(second.included, first.included);
  assert.equal(await readFile(join(out, "feed.json"), "utf8"), firstText);
  const other = await exportOf(await seriesSource(), "fresh");
  assert.deepEqual(other.feed.presets.map((preset) => preset.id), (JSON.parse(firstText) as PresetFeed).presets.map((preset) => preset.id));
});

test("a complete receipt that does not hold together leaves the whole run out as series_invalid", async () => {
  for (const [name, options] of [["tampered prompt", { tamperPrompt: 3 }], ["no manifest", { noManifest: true }]] as const) {
    const { summary, feed } = await exportOf(await seriesSource(options), "invalid");
    assert.equal(feed.presets.length, 0, name);
    assert.equal(summary.excluded.length, 1, name);
    assert.equal(summary.excluded[0]!.id, RUN);
    assert.equal(summary.excluded[0]!.reason, "series_invalid", name);
  }
});

test("a series run is not exported twice, and an id that is already taken is left out", async () => {
  const root = await seriesSource();
  await writeRun(root, { id: `${RUN}-1`, title: "다른 회차" });
  const { summary, feed } = await exportOf(root, "dup");
  assert.equal(feed.presets.length, 6);
  assert.equal(feed.presets.filter((preset) => preset.id === `${RUN}-1`).length, 1);
  assert.deepEqual(summary.excluded.map((entry) => `${entry.id} ${entry.reason}`), [`${RUN}-1 invalid_item`]);
});

test("a revoked series run gives nothing, and the series is not counted when its run is on the exclusion list", async () => {
  const revoked = await seriesSource();
  await mkdir(join(revoked, "history"), { recursive: true });
  await writeFile(join(revoked, "history", "index.jsonl"), `${JSON.stringify({ run: RUN, outcome: "revoked" })}\n`);
  const got = await exportOf(revoked, "revoked");
  assert.equal(got.feed.presets.length, 0);
  assert.deepEqual(got.summary.excluded, [{ id: RUN, reason: "revoked" }]);
  const out = join(base, `out-listed-${++seq}`);
  const listed = await exportThreadsFeed({ sourceDir: await seriesSource(), outDir: out, exclusions: [{ id: `${RUN}-4`, reason: "test" }] });
  assert.equal(listed.included.length, 5);
  assert.deepEqual(listed.excluded.map((entry) => `${entry.id} ${entry.reason}`), [`${RUN}-4 excluded_by_list`]);
});

function health(feedDir: string, summary: unknown) {
  const summaryFile = join(feedDir, "summary.json");
  return writeFile(summaryFile, JSON.stringify(summary)).then(() => spawnSync(process.execPath, [join(repo, "scripts", "presets", "feed-health-check.mjs"), "--feed", join(feedDir, "feed.json"), "--summary", summaryFile], { encoding: "utf8" }));
}

test("the health check passes the six presets, stops a card the manifest left untagged, and reports a broken series", async () => {
  const good = await exportOf(await seriesSource(), "health-ok");
  assert.equal((await health(good.out, good.summary)).status, 0);
  const untagged = await exportOf(await seriesSource({ framingOf: (order) => (order === 2 ? null : "upper") }), "health-null");
  assert.equal(untagged.feed.presets.length, 6);
  assert.equal(untagged.feed.presets.find((preset) => preset.id === `${RUN}-2`)!.framing, null);
  const stopped = await health(untagged.out, untagged.summary);
  assert.equal(stopped.status, 6);
  assert.match(stopped.stderr, new RegExp(`${RUN}-2`));
  const badPeople = await exportOf(await seriesSource({ peopleOf: (order) => (order === 5 ? null : 1) }), "health-people");
  assert.equal((await health(badPeople.out, badPeople.summary)).status, 6);
  const broken = await exportOf(await seriesSource({ tamperPrompt: 1 }), "health-invalid");
  const reported = await health(broken.out, broken.summary);
  assert.equal(reported.status, 7);
  assert.match(reported.stderr, /series_invalid/);
});

test("the count guard lets a feed that gained the six presets through", async () => {
  const root = await seriesSource();
  await writeRun(root, { id: "2026-12-01-lunch" });
  const { out, feed } = await exportOf(root, "guard");
  assert.equal(feed.presets.length, 7);
  const run = (min: string) => spawnSync(process.execPath, [join(repo, "scripts", "presets", "feed-count-guard.mjs"), "--feed", join(out, "feed.json"), "--min-count", min], { encoding: "utf8" });
  assert.equal(run("1").status, 0, "one legacy run before the series: 7 >= 1");
  assert.equal(run("7").status, 0);
  assert.equal(run("8").status, 4);
});

test("a per-card prompt override still exports a second time into the same folder", async () => {
  const root = await seriesSource();
  const prompts = join(base, `ov-prompts-${++seq}`);
  await mkdir(prompts, { recursive: true });
  await writeFile(join(prompts, `${RUN}-1.txt`), "A replacement style prompt long enough for the feed.\n");
  const out = join(base, `out-ov-${++seq}`);
  const first = await exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } });
  assert.equal(first.included.length, 6);
  assert.equal(first.overrides?.prompts, 1);
  const second = await exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } });
  assert.equal(second.included.length, 6);
  assert.equal(second.overrides?.prompts, 1);
  assert.ok(!second.overrides?.unmatchedIds?.includes(`${RUN}-1`));
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8")) as PresetFeed;
  assert.equal(feed.presets.find((preset) => preset.id === `${RUN}-1`)!.prompt, "A replacement style prompt long enough for the feed.");
});

test("a per-card override does not fail when the parent run is held and its folder is gone", async () => {
  const root = await seriesSource();
  const prompts = join(base, `ov-held-${++seq}`);
  await mkdir(prompts, { recursive: true });
  await writeFile(join(prompts, `${RUN}-1.txt`), "A replacement style prompt long enough for the feed.\n");
  const out = join(base, `out-held-${++seq}`);
  await exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } });
  await writeHistory(root, [{ run: RUN, outcome: "held" }]);
  await rm(join(root, "runs", RUN), { recursive: true });
  const second = await exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } });
  assert.ok(second.overrides?.unmatchedIds?.includes(`${RUN}-1`));
  assert.equal(second.included.filter((id) => id.startsWith(`${RUN}-`)).length, 0);
});

test("a missing parent run with a per-card override still throws", async () => {
  const root = await seriesSource();
  const prompts = join(base, `ov-miss-${++seq}`);
  await mkdir(prompts, { recursive: true });
  await writeFile(join(prompts, `${RUN}-1.txt`), "A replacement style prompt long enough for the feed.\n");
  const out = join(base, `out-miss-${++seq}`);
  await exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } });
  await rm(join(root, "runs", RUN), { recursive: true });
  await assert.rejects(
    () => exportThreadsFeed({ sourceDir: root, outDir: out, overrideDirs: { prompts } }),
    /Missing published override runs: 2026-12-04-dinner-1/,
  );
});

test("a complete series attaches Threads views from post/insights.jsonl onto each card", async () => {
  const root = await seriesSource();
  await writeFile(join(root, "runs", RUN, "post", "insights.jsonl"), [
    JSON.stringify({ stage: "early", media_id: "body-1", metrics: { views: 1900, likes: 30 } }),
    JSON.stringify({ stage: "24h", media_id: "body-1", metrics: { views: 12400, likes: 210 } }),
  ].join("\n") + "\n");
  const { feed } = await exportOf(root, "insights");
  assert.equal(feed.presets.length, 6);
  for (const preset of feed.presets) {
    assert.deepEqual(preset.metrics, { threadsViews: 12400 });
  }
});

