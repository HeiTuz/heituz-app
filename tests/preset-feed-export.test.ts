import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { exportThreadsFeed, buildFeed, EMPTY_FEED_TIME } from "../lib/presetFeed/exportThreads.js";
import { formatExportReport } from "../lib/presetFeed/exportReport.js";
import { isInside } from "../lib/presetFeed/exportGuard.js";
import { namesOfRun, publicModelLabel } from "../lib/presetFeed/threadsRun.js";
import { encodeThumb, thumbName, THUMB_RECIPE } from "../lib/presetFeed/thumbnails.js";
import { FEED_EXCLUSIONS } from "../lib/presetFeed/exclusions.js";
import { parsePresetFeed } from "../shared/preset/feedSchema.js";
import { DirectoryFeedSource } from "../lib/presetFeed/feedSource.js";
import { snapshotTree, STYLE_PROMPT, writeHistory, writeRun, type RunSpec } from "./_presetFeedFixture.js";

const run = promisify(execFile);
let base: string;
let seq = 0;

before(async () => { base = await mkdtemp(join(tmpdir(), "imggen2-feed-")); });
after(async () => { await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

async function threadsRoot(runs: readonly RunSpec[], history: readonly { run: string; outcome: string }[] = []): Promise<string> {
  const root = join(base, `threads-${++seq}`);
  await mkdir(join(root, "runs"), { recursive: true });
  for (const spec of runs) await writeRun(root, spec);
  if (history.length > 0) await writeHistory(root, history);
  return root;
}

const outDir = (): string => join(base, `out-${++seq}`);
const reasons = (summary: { excluded: readonly { id: string; reason: string }[] }) => Object.fromEntries(summary.excluded.map((entry) => [entry.id, entry.reason]));

const GOOD: RunSpec[] = [
  { id: "2026-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", title: "바위 해변", permalink: "https://www.threads.com/@someone/post/lunch" },
  { id: "2026-10-13-dinner", writtenAt: "2026-10-13T10:30:00+00:00", aspect: "4:5", family: "night snap" },
  { id: "2026-10-12-lunch", writtenAt: "2026-10-12T03:30:00+00:00", aspect: null },
];

test("published runs become presets, newest first, with WebP thumbnails whose short edge is 512px", async () => {
  const source = await threadsRoot(GOOD);
  const out = outDir();
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.deepEqual(summary.included, ["2026-10-13-dinner", "2026-10-13-lunch", "2026-10-12-lunch"]);
  assert.deepEqual(summary.excluded, []);
  const parsed = parsePresetFeed(JSON.parse(await readFile(join(out, "feed.json"), "utf8")));
  assert.equal(parsed.ok, true);
  const feed = (parsed as { ok: true; feed: ReturnType<typeof buildFeed> }).feed;
  const lunch = feed.presets.find((preset) => preset.id === "2026-10-13-lunch")!;
  assert.equal(lunch.title, "바위 해변 여름 필름");
  assert.equal(lunch.family, "coastal vacation portrait");
  assert.equal(lunch.aspect, "3:4");
  assert.equal(feed.presets.find((preset) => preset.id === "2026-10-12-lunch")!.aspect, null);
  assert.equal(lunch.slot, "lunch");
  assert.equal(lunch.date, "2026-10-13");
  assert.equal(lunch.publishedAt, "2026-10-13T03:30:00.000Z");
  assert.equal(lunch.modelLabel, "Test Model 1");
  assert.deepEqual(lunch.source, { kind: "threads", permalink: "https://www.threads.com/@someone/post/lunch" });
  assert.equal(lunch.cover, lunch.images[0]);
  assert.equal(lunch.images.length, 4);
  assert.equal(lunch.prompt, STYLE_PROMPT);
  assert.equal(feed.generatedAt, "2026-10-13T10:30:00.000Z");
  for (const path of lunch.images) {
    const meta = await sharp(join(out, path)).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(Math.min(meta.width!, meta.height!), 512, "the short edge is 512 px");
    assert.equal(Math.max(meta.width!, meta.height!), 640, "the whole picture is kept (800x1000 becomes 512x640)");
    assert.equal(meta.exif, undefined, "no metadata is carried over");
  }
});

test("a thumbnail is a new encoding of the picture, never its bytes", async () => {
  const source = await threadsRoot([GOOD[0]!]);
  const out = outDir();
  await exportThreadsFeed({ sourceDir: source, outDir: out });
  const original = await readFile(join(source, "runs", "2026-10-13-lunch", "post", "image-1.jpg"));
  for (const name of await readdir(join(out, "thumbs"))) {
    const thumb = await readFile(join(out, "thumbs", name));
    assert.notDeepEqual(thumb, original);
    assert.equal(thumb.includes(original.subarray(0, 64)), false);
  }
});

test("only runs whose publication is confirmed count, and each other run is left out with its reason", async () => {
  const source = await threadsRoot([
    ...GOOD.slice(0, 1),
    { id: "2026-10-01-a", status: "held" },
    { id: "2026-10-01-b", status: "active", noPost: true },
    { id: "2026-10-01-c", receipt: "none" },
    { id: "2026-10-01-d", receipt: "other-run" },
    { id: "2026-10-01-e", receipt: "unposted" },
    { id: "2026-10-01-f", receipt: "no-attachment-match" },
    { id: "2026-10-01-g", attachmentCharsDelta: 3 },
    { id: "2026-10-01-h", tamperedImage: true },
    { id: "2026-10-01-m", corruptImage: true },
    { id: "2026-10-01-i", noPost: true },
    { id: "2026-10-01-j", prompt: "[1] Model A\nSame text.\n\n[2] Model B\nSame text." },
    { id: "2026-10-01-k", modelLabels: ["내 Soul 캐릭터 Aoi"] },
    { id: "2026-10-01-l" },
  ], [{ run: "2026-10-01-l", outcome: "post_ready" }, { run: "2026-10-01-l", outcome: "revoked" }]);
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.deepEqual(summary.included, ["2026-10-13-lunch"]);
  assert.deepEqual(reasons(summary), {
    "2026-10-01-a": "held", "2026-10-01-b": "not_post_ready", "2026-10-01-c": "no_publish_receipt", "2026-10-01-d": "receipt_run_mismatch",
    "2026-10-01-e": "publish_not_confirmed", "2026-10-01-f": "prompt_not_public", "2026-10-01-g": "attachment_mismatch",
    "2026-10-01-h": "image_hash_mismatch", "2026-10-01-i": "no_post_package", "2026-10-01-j": "prompt_ambiguous",
    "2026-10-01-k": "model_label_missing", "2026-10-01-l": "revoked", "2026-10-01-m": "image_unreadable",
  });
  assert.match(formatExportReport(summary, "/out"), /2026-10-01-j: prompt_ambiguous \(multi_variant_prompt\)/);
});

test("a run revoked and published again counts; a held one that was reopened counts only when its last outcome says so", async () => {
  const source = await threadsRoot([{ id: "2026-10-02-a" }, { id: "2026-10-02-b" }], [
    { run: "2026-10-02-a", outcome: "post_ready" }, { run: "2026-10-02-a", outcome: "revoked" }, { run: "2026-10-02-a", outcome: "post_ready" },
    { run: "2026-10-02-b", outcome: "post_ready" }, { run: "2026-10-02-b", outcome: "held" },
  ]);
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.deepEqual(summary.included, ["2026-10-02-a"]);
  assert.equal(reasons(summary)["2026-10-02-b"], "held");
});

test("a picture that cannot be decoded leaves its run out and writes no thumbnail for it", async () => {
  const source = await threadsRoot([GOOD[0]!, { id: "2026-10-03-a", corruptImage: true }]);
  const out = outDir();
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.equal(reasons(summary)["2026-10-03-a"], "image_unreadable");
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8"));
  const named = new Set(feed.presets.flatMap((preset: { images: string[] }) => preset.images));
  assert.deepEqual((await readdir(join(out, "thumbs"))).map((name) => `thumbs/${name}`).sort(), [...named].sort(), "no orphan thumbnail");
});

test("people and references are taken out of the prompt, and the report says how many prompts were touched", async () => {
  const dirty = `${STYLE_PROMPT}\n\nThe woman is Xiǎo Lán, keep her face. Use the reference image for her features.\n\nA beautiful Korean woman in her early 20s with a softly tapered oval face, a small refined nose and softly defined cheekbones.`;
  const source = await threadsRoot([{ id: "2026-10-04-a", characters: ["Xiǎo Lán"], prompt: dirty }]);
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.deepEqual(summary.included, ["2026-10-04-a"]);
  assert.deepEqual(summary.stripped, [{ id: "2026-10-04-a", reasons: ["name", "reference", "face"] }]);
  assert.deepEqual(namesOfRun({ concept: { characters: ["Xiǎo Lán"] } }), ["Xiǎo Lán", "XiǎoLán"]);
  assert.equal(publicModelLabel(["Studio Soul v2 · 내 Soul 캐릭터 Aoi"], []), "Studio Soul v2");
  assert.equal(publicModelLabel(["Model A", "Model A", "Model B"], []), "Model A / Model B");
});

test("the same runs give the same files, byte for byte, in any output folder", async () => {
  const source = await threadsRoot(GOOD);
  const first = outDir();
  const second = outDir();
  await exportThreadsFeed({ sourceDir: source, outDir: first });
  await exportThreadsFeed({ sourceDir: source, outDir: second });
  assert.deepEqual(await readFile(join(first, "feed.json")), await readFile(join(second, "feed.json")));
  const names = await readdir(join(first, "thumbs"));
  assert.deepEqual(names, await readdir(join(second, "thumbs")));
  for (const name of names) assert.deepEqual(await readFile(join(first, "thumbs", name)), await readFile(join(second, "thumbs", name)));
  const feed = JSON.parse(await readFile(join(first, "feed.json"), "utf8"));
  assert.equal(feed.feedVersion, buildFeed(feed.presets).feedVersion, "the version is the digest of the presets");
});

test("a thumbnail that is there is reused by its digest, and one nobody names any more is removed", async () => {
  const source = await threadsRoot(GOOD);
  const out = outDir();
  const first = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.deepEqual(first.thumbs, { written: 12, reused: 0, removed: 0 });
  const marker = join(out, "thumbs", (await readdir(join(out, "thumbs")))[0]!);
  const stamp = new Date("2020-01-01T00:00:00Z");
  await utimes(marker, stamp, stamp);
  await writeFile(join(out, "thumbs", "ffffffffffffffff.webp"), "orphan");
  await writeFile(join(out, "thumbs", "leftover.webp.123.tmp"), "half");
  await writeFile(join(out, "notes.txt"), "mine");
  const second = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.deepEqual(second.thumbs, { written: 0, reused: 12, removed: 2 });
  assert.equal(second.feedWritten, false, "an unchanged feed is not rewritten");
  assert.equal((await stat(marker)).mtimeMs, stamp.getTime(), "a reused thumbnail is not touched");
  assert.equal(await readFile(join(out, "notes.txt"), "utf8"), "mine", "files that are not thumbnails are left alone");
  await rm(join(source, "runs", "2026-10-13-lunch"), { recursive: true });
  const third = await exportThreadsFeed({ sourceDir: source, outDir: out });
  assert.deepEqual(third.included, ["2026-10-13-dinner", "2026-10-12-lunch"]);
  assert.equal(third.thumbs.removed, 4, "the vanished run's thumbnails go");
  assert.equal((await readdir(join(out, "thumbs"))).length, 8);
});

test("the source is only read: nothing in it is created, changed or removed, and the output cannot be inside it", async () => {
  const source = await threadsRoot([...GOOD, { id: "2026-10-01-a", status: "held" }], [{ run: "2026-10-12-lunch", outcome: "post_ready" }]);
  const before = await snapshotTree(source);
  await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.deepEqual(await snapshotTree(source), before);
  await assert.rejects(exportThreadsFeed({ sourceDir: source, outDir: join(source, "feed") }), /outside the source/);
  await assert.rejects(exportThreadsFeed({ sourceDir: source, outDir: source }), /outside the source/);
  await assert.rejects(exportThreadsFeed({ sourceDir: join(base, "nothing-here"), outDir: outDir() }), /not a directory/);
  assert.deepEqual(await snapshotTree(source), before);
});

test("the output folder checks: a name starting with two dots is inside, a link into the source is inside, a folder of other things is refused", async () => {
  const source = await threadsRoot(GOOD.slice(0, 1));
  assert.equal(await isInside(source, join(source, "..cache")), true);
  assert.equal(await isInside(source, join(source, "..", "sibling")), false);
  assert.equal(await isInside(join(source, "runs"), source), false);
  const link = join(base, `link-${++seq}`);
  await symlink(source, link);
  await assert.rejects(exportThreadsFeed({ sourceDir: source, outDir: join(link, "feed") }), /outside the source/);
  const foreign = outDir();
  await mkdir(foreign, { recursive: true });
  await writeFile(join(foreign, "my-notes.txt"), "not a feed");
  await assert.rejects(exportThreadsFeed({ sourceDir: source, outDir: foreign }), /holds no feed/);
  assert.equal(await readFile(join(foreign, "my-notes.txt"), "utf8"), "not a feed");
});

test("two exports do not run in one folder at once; a lock left by a dead process is taken over", async () => {
  const source = await threadsRoot(GOOD.slice(0, 1));
  const out = outDir();
  await mkdir(out, { recursive: true });
  await writeFile(join(out, ".export.lock"), String(process.pid));
  await assert.rejects(exportThreadsFeed({ sourceDir: source, outDir: out }), /Another export is running/);
  await writeFile(join(out, ".export.lock"), "999999999");
  assert.deepEqual((await exportThreadsFeed({ sourceDir: source, outDir: out })).included, ["2026-10-13-lunch"]);
  assert.deepEqual((await readdir(out)).sort(), ["feed.json", "thumbs"], "the lock is released");
});

test("a title that names a person of the run leaves the run out", async () => {
  const source = await threadsRoot([{ id: "2026-10-05-a", characters: ["Aoi"], title: "Aoi의 해변 스냅" }, GOOD[0]!]);
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.equal(reasons(summary)["2026-10-05-a"], "title_names_person");
});

test("a run on the exclusion list stays out with its reason, even though its own records would let it in", async () => {
  const source = await threadsRoot([GOOD[0]!, { id: "2026-10-06-named", title: "배우 이름 코어" }]);
  const out = outDir();
  const listed = [{ id: "2026-10-06-named", reason: "실존 인물 이름이 제목에 들어 있음" }, { id: "2026-10-06-absent", reason: "not in this source" }];
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: out, exclusions: listed });
  assert.deepEqual(summary.included, ["2026-10-13-lunch"]);
  assert.deepEqual(summary.excluded, [{ id: "2026-10-06-named", reason: "excluded_by_list", detail: "실존 인물 이름이 제목에 들어 있음" }]);
  assert.match(formatExportReport(summary, out), /2026-10-06-named: excluded_by_list \(실존 인물 이름이 제목에 들어 있음\)/);
  const feed = JSON.parse(await readFile(join(out, "feed.json"), "utf8"));
  assert.equal(feed.presets.some((preset: { id: string }) => preset.id === "2026-10-06-named"), false);
  const unlisted = await exportThreadsFeed({ sourceDir: source, outDir: outDir(), exclusions: [] });
  assert.deepEqual(unlisted.included, ["2026-10-13-lunch", "2026-10-06-named"].sort().reverse(), "without the list it is a normal run");
});

test("the default list holds the two person-name runs the user decided on, and the three published runs the feed layer cannot use", async () => {
  assert.deepEqual(FEED_EXCLUSIONS.map((entry) => entry.id), [
    "2026-10-11-hanyuju", "2026-10-12-ryeowon", "2026-10-06-lunch", "2026-11-30-morning", "2026-11-12-ivory-ccd",
  ]);
  for (const entry of FEED_EXCLUSIONS) assert.notEqual(entry.reason.trim(), "", `${entry.id} has a reason`);
  const source = await threadsRoot([GOOD[0]!, { id: "2026-10-11-hanyuju", title: "으른여자 한유주코어" }]);
  const summary = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  assert.equal(reasons(summary)["2026-10-11-hanyuju"], "excluded_by_list");
  assert.deepEqual(summary.included, ["2026-10-13-lunch"]);
});

test("an empty source gives an empty feed that still validates", async () => {
  const out = outDir();
  const summary = await exportThreadsFeed({ sourceDir: await threadsRoot([]), outDir: out });
  assert.deepEqual(summary.included, []);
  assert.equal(summary.generatedAt, EMPTY_FEED_TIME);
  assert.equal(parsePresetFeed(JSON.parse(await readFile(join(out, "feed.json"), "utf8"))).ok, true);
});

test("a thumbnail's name depends on the picture and the recipe", () => {
  assert.match(thumbName("a".repeat(64)), /^[0-9a-f]{16}\.webp$/);
  assert.notEqual(thumbName("a".repeat(64)), thumbName("b".repeat(64)));
  assert.match(THUMB_RECIPE, /512/);
});

test("the command line writes the same feed and prints the report", async () => {
  const source = await threadsRoot(GOOD.slice(0, 2));
  const out = outDir();
  const before = await snapshotTree(source);
  const script = join(import.meta.dirname, "..", "scripts", "presets", "export-threads-feed.mjs");
  const done = await run(process.execPath, ["--import", "tsx", script, "--source", source, "--out", out], { env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "" } });
  assert.match(done.stdout, /included 2: 2026-10-13-dinner, 2026-10-13-lunch/);
  assert.match(done.stdout, /thumbnails written 8, reused 0, removed 0/);
  const direct = outDir();
  await exportThreadsFeed({ sourceDir: source, outDir: direct });
  assert.deepEqual(await readFile(join(out, "feed.json")), await readFile(join(direct, "feed.json")));
  assert.deepEqual(await snapshotTree(source), before);
  await assert.rejects(run(process.execPath, ["--import", "tsx", script], {}), (error: { code?: number; stderr?: string }) => error.code === 2 && /usage/.test(error.stderr ?? ""));
  await assert.rejects(run(process.execPath, ["--import", "tsx", script, "--source", source, "--out", join(source, "inside")], {}), (error: { code?: number; stderr?: string }) => error.code === 1 && /outside the source/.test(error.stderr ?? ""));
});

test("local sync replaces prompts by published ID and preserves the base feed and its images", async () => {
  const source = await threadsRoot(GOOD.slice(0, 2));
  const published = outDir();
  await exportThreadsFeed({ sourceDir: source, outDir: published });
  const before = await snapshotTree(published);
  const out = outDir();
  const prompts = outDir();
  await mkdir(prompts);
  const id = "2026-10-13-lunch";
  const replacement = "[1] 새 문안\n\n[2] Keep this line 그대로.";
  await writeFile(join(prompts, `${id}.txt`), `${replacement}\n`);
  const sync = join(import.meta.dirname, "..", "scripts", "presets", "sync-vm-feed.sh");
  const args = [sync, "--base-feed", published, out, process.execPath, "--prompts-dir", prompts, "--local-only"];
  const first = JSON.parse((await run("bash", args, {})).stdout);
  assert.equal(first.overridden, 1);
  assert.equal(first.feedWritten, true);
  const original = JSON.parse(await readFile(join(published, "feed.json"), "utf8"));
  const derived = JSON.parse(await readFile(join(out, "feed.json"), "utf8"));
  assert.notEqual(derived.feedVersion, original.feedVersion);
  assert.equal(derived.generatedAt, original.generatedAt);
  const expected = original.presets.map((item: { id: string }) => item.id === id ? { ...item, prompt: replacement } : item);
  assert.deepEqual(derived.presets, expected);
  const appSource = new DirectoryFeedSource(out);
  assert.equal((await appSource.load()).feed?.presets.find((item) => item.id === id)?.prompt, replacement);
  for (const path of derived.presets.flatMap((item: { images: string[] }) => item.images)) {
    assert.deepEqual(await readFile(join(out, path)), await readFile(join(published, path)));
  }
  const second = JSON.parse((await run("bash", args, {})).stdout);
  assert.equal(second.feedVersion, first.feedVersion);
  assert.equal(second.feedWritten, false);
  assert.deepEqual(second.thumbs, { written: 0, reused: first.thumbs.written, removed: 0 });
  const written = await snapshotTree(out);
  await writeFile(join(prompts, "unpublished.txt"), "Unknown run\n");
  await assert.rejects(run("bash", args, {}), /No matching published preset.*unpublished.txt/);
  await rm(join(prompts, "unpublished.txt"));
  await writeFile(join(prompts, `${id}.txt`), "\n");
  await assert.rejects(run("bash", args, {}), /Invalid prompt/);
  assert.deepEqual(await snapshotTree(out), written);
  assert.deepEqual(await snapshotTree(published), before);
});

test("daily runs sync applies persistent overrides after publication checks and preserves the other selects", async () => {
  const id = GOOD[0]!.id;
  const unconfirmed = "2026-10-14-lunch";
  const tampered = "2026-10-14-dinner";
  const source = await threadsRoot([GOOD[0]!, { id: unconfirmed, receipt: "none" }, { id: tampered, tamperedImage: true }]);
  const overrides = outDir();
  const prompts = join(overrides, "prompts");
  const images = join(overrides, "thumbs");
  await mkdir(prompts, { recursive: true });
  await mkdir(images);
  const replacement = "A new conversion.\n\nKeep the exact line break.";
  const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#e45e41" } }).png().toBuffer();
  for (const [runId, format] of [[id, "png"], [unconfirmed, "webp"], [tampered, "png"]] as const) {
    await writeFile(join(prompts, `${runId}.txt`), `${replacement}\n`);
    await writeFile(join(images, `${runId}.${format}`), format === "png" ? png : await sharp(png).webp().toBuffer());
  }
  const originalDir = outDir();
  await exportThreadsFeed({ sourceDir: source, outDir: originalDir });
  const original = (await new DirectoryFeedSource(originalDir).load()).feed!.presets[0]!;
  const coverBytes = await encodeThumb(png);
  const sync = join(import.meta.dirname, "..", "scripts", "presets", "sync-vm-feed.sh");
  const out = outDir();
  const env = { ...process.env, IMGGEN2_PRESET_FEED_OVERRIDES_DIR: overrides };
  const syncLocal = async () => JSON.parse((await run("bash", [sync, source, out, process.execPath, "--local-only"], { env })).stdout);
  const first = await syncLocal();
  assert.deepEqual(first.overrides, { prompts: 1, covers: 1, unmatchedIds: [tampered, unconfirmed] });
  assert.deepEqual(reasons(first), { [unconfirmed]: "no_publish_receipt", [tampered]: "image_hash_mismatch" });
  const replaced = (await new DirectoryFeedSource(out).load()).feed!.presets[0]!;
  assert.notEqual(replaced.cover, original.cover);
  assert.deepEqual(replaced, { ...original, prompt: replacement, cover: replaced.cover, images: [replaced.cover, ...original.images.slice(1)] });
  assert.deepEqual(await readFile(join(out, replaced.cover)), coverBytes);
  const nextId = "2026-10-15-lunch";
  await writeRun(source, { id: nextId });
  const webp = await sharp(png).webp().toBuffer();
  await writeFile(join(images, `${nextId}.webp`), webp);
  const second = await syncLocal();
  assert.deepEqual(second.included, [nextId, id]);
  assert.deepEqual(second.overrides, { ...first.overrides, covers: 2 });
  const synced = (await new DirectoryFeedSource(out).load()).feed!.presets;
  assert.deepEqual(synced[1], replaced);
  assert.equal(synced[0]?.prompt, STYLE_PROMPT);
  assert.deepEqual(await readFile(join(out, synced[0]!.cover)), await encodeThumb(webp));
  const feedBeforeFailure = await readFile(join(out, "feed.json"));
  await writeFile(join(images, `${id}.png`), "broken");
  await assert.rejects(syncLocal(), /Invalid override image format/);
  assert.deepEqual(await readFile(join(out, "feed.json")), feedBeforeFailure);
  const runPath = join(source, "runs", id);
  await rm(runPath, { recursive: true });
  await assert.rejects(syncLocal(), /Missing published override runs/);
  assert.deepEqual(await readFile(join(out, "feed.json")), feedBeforeFailure);
  await writeHistory(source, [{ run: id, outcome: "revoked" }]);
  const revoked = await syncLocal();
  assert.deepEqual(revoked.included, ["2026-10-15-lunch"]);
  assert.ok(revoked.overrides.unmatchedIds.includes(id));
});

test("the identity check only reports by default, and leaves out a run with a high finding when asked to", async () => {
  // Given
  const aged = `${STYLE_PROMPT} She is an adult woman in her twenties.`;
  const source = await threadsRoot([{ id: "2026-10-04-a", prompt: aged }, { id: "2026-10-04-b" }]);
  // When
  const reported = await exportThreadsFeed({ sourceDir: source, outDir: outDir() });
  const excluded = await exportThreadsFeed({ sourceDir: source, outDir: outDir(), identityLint: "exclude" });
  // Then
  assert.deepEqual([...reported.included].sort(), ["2026-10-04-a", "2026-10-04-b"]);
  assert.deepEqual(reported.identity, { mode: "report", prompts: [{ id: "2026-10-04-a", findings: [{ code: "A1", quote: "She is an adult woman in her twenties.", severity: "high" }] }] });
  assert.match(formatExportReport(reported, "/out"), /report only\): 1 prompts, high 1/);
  assert.match(formatExportReport(reported, "/out"), /2026-10-04-a: A1\/high "She is an adult woman in her twenties\."/);
  assert.deepEqual(excluded.included, ["2026-10-04-b"]);
  assert.deepEqual(excluded.excluded, [{ id: "2026-10-04-a", reason: "identity_lint", detail: "A1" }]);
});
