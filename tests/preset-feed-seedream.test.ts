import test from "node:test";
import assert from "node:assert/strict";
import { SEEDREAM_IDENTITY, SEEDREAM_MAX_WORDS, countSeedreamWords, seedreamPolish, seedreamPolishDetailed } from "../lib/presetFeed/seedreamPolish.js";
import { lintIdentity } from "../shared/preset/identityLint.js";
import { FEED_SHORT_TITLES, runMetadata } from "../lib/presetFeed/feedMetadata.js";
import { PRESET_FRAMINGS } from "../shared/preset/feedTypes.js";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { formatExportReport } from "../lib/presetFeed/exportReport.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRun } from "./_presetFeedFixture.js";

const LAYERED = [
  "A 35mm film snapshot taken across a restaurant table of a woman seated in a 블랙 니트, a quiet 필카 감성 photo.",
  "In either case 7.5등신, 小头 over 直角肩 and 天鹅颈.",
  "## Hair and makeup",
  "긴 생머리 — Long straight black hair falls past the shoulders on both sides, a little past the chest at the front, 긴 생머리.",
  "## Pose",
  "턱 괴기 — Her left elbow rests on the tabletop and that hand comes up along the side of her face, 턱 괴기.",
  "## Light",
  "soft key light — The key light falls from slightly above, so a soft warm 高光 sits on the forehead and the 暗部 turn gently on the near cheek.",
  "## Camera",
  "vertical frame — A vertical 5:8 frame from the ceiling moulding to the near edge of the table.",
  "## Finish",
  "실사 촬영 — A real person photographed on location, never an illustration or anime, 실사 촬영.",
  "FRAME: vertical 3:4 aspect ratio.",
  "[…]",
].join("\n");

test("a layered prompt becomes one English paragraph with the Seedream sentences in order", () => {
  // Given / When
  const out = seedreamPolish(LAYERED);
  // Then
  assert.doesNotMatch(out, /\n|##|—|FRAME|\[…\]|5:8/);
  assert.doesNotMatch(out.replace("필카 감성", ""), /[가-힣\u4e00-\u9fff]/u);
  assert.match(out, /^A 35mm film snapshot taken across a restaurant table of a woman seated in a black knit, a quiet 필카 감성 photo\./);
  assert.equal(out.split(SEEDREAM_IDENTITY).length, 2);
  assert.ok(out.indexOf(SEEDREAM_IDENTITY) < out.indexOf("Her left elbow"));
  assert.ok(out.indexOf("Her left elbow") < out.indexOf("Long straight black hair"));
  assert.deepEqual(lintIdentity(out), [], "no head-count formula, no image number, no other identity phrase");
  assert.match(out, /a soft warm highlight sits on the forehead and the shadows turn/);
  assert.match(out, /This is a real person photographed on location as a 35mm film snapshot, not an illustration, anime, 3D render or plastic CGI, with no on-screen text, watermark, collage border or extra fingers\.$/);
});

test("a long prompt is cut under 600 words keeping the light and the look names", () => {
  // Given
  const filler = Array.from({ length: 40 }, (_, index) => `props ${index} — A small object number ${index} rests on the table near the glass, ${"catching soft warm light on its rim and surface, ".repeat(2)}and nothing else.`);
  const text = `${LAYERED.replace("## Light", `## Props\n${filler.join("\n")}\n## Light`)}`;
  // When
  const out = seedreamPolish(text);
  // Then
  assert.ok(countSeedreamWords(out) < SEEDREAM_MAX_WORDS);
  assert.match(out, /so a soft warm highlight sits on the forehead/);
  assert.match(out, /필카 감성/);
  assert.match(out, /^A 35mm film snapshot/);
});

test("a phone photo gets no pore sentence and a polished paragraph is stable", () => {
  // Given
  const phone = "A smartphone photo taken at night in a dark kitchen, a woman at the open fridge.\n## Camera\n눈높이 — Shot at eye level on a phone lens.";
  // When
  const once = seedreamPolish(phone);
  // Then
  assert.doesNotMatch(once, /pores/);
  assert.equal(seedreamPolish(once), once);
});

test("an unknown word taken out where it leaves a phrase without its noun is reported, never repaired", () => {
  // Given
  const prompt = "A grainy film snapshot of a woman on a white sofa, a small 꼬마강아지 on the rug looking up at her.\n## Light\n창가 — Soft window light falls across the 아늑한 room.";
  // When
  const polished = seedreamPolishDetailed(prompt);
  // Then
  assert.deepEqual(polished.broken, ["A grainy film snapshot of a woman on a white sofa, a small on the rug looking up at her."]);
  assert.match(polished.prompt, /Soft window light falls across the room\./);
  assert.equal(seedreamPolish(prompt), polished.prompt);
});

test("an English head-count sentence is left out too", () => {
  // Given / When
  const out = seedreamPolish("A 35mm film snapshot of a woman on a sofa. She has 7.5-head proportions, a small head over level shoulders and a long neck. She lies on her side.");
  // Then
  assert.doesNotMatch(out, /7\.5|level shoulders|long neck/);
  assert.match(out, /She lies on her side\./);
});

test("a head-count phrase alone is cut and the rest of its sentence stays", () => {
  // Given / When
  const out = seedreamPolish("A 35mm film snapshot of a woman on a sofa. She wears a long white slit dress against a red backdrop, her 8등신 silhouette. She lies on her side.");
  // Then
  assert.doesNotMatch(out, /8등신/);
  assert.match(out, /long white slit dress against a red backdrop/);
});

test("run metadata gives the curated title and tags, and nothing for a run it does not list", () => {
  // Given / When / Then
  assert.equal(Object.keys(FEED_SHORT_TITLES).length, 150);
  assert.equal(runMetadata("2026-11-30-lunch").title, "레스토랑 필름 스냅");
  assert.equal(runMetadata("2026-11-30-dinner").title, "드림코어 나비 화보");
  assert.equal(runMetadata("2026-11-28-lunch").people, 2);
  assert.equal(runMetadata("2026-11-26-lunch").people, 2);
  assert.equal(runMetadata("2026-11-27-lunch").people, 1);
  assert.ok(PRESET_FRAMINGS.includes(runMetadata("2026-11-29-lunch").framing as never));
  assert.deepEqual(runMetadata("2026-12-31-lunch"), { title: undefined, framing: undefined, people: undefined });
});

test("the exporter writes a Seedream run's prompt as the ModelArk paragraph only when asked, and other models keep theirs", async () => {
  // Given
  const base = await mkdtemp(join(tmpdir(), "imggen2-seedream-"));
  const layered = `A 35mm film snapshot taken across a restaurant table of a woman seated in a 블랙 니트, one photograph.\n\n## Pose\n식탁에 앉기 — She sits facing the camera almost straight on behind a marble table, one hand propping her cheek.\n\n## Light\n천장 램프 — Warm yellow lamps in the ceiling pool soft amber light on the plaster, the column and the tabletop of the quiet room.\n\n## Scene\n西餐厅 — A high, classically finished restaurant interior fills the background: cream plaster walls, a square cream column and a veined stone tabletop.`;
  const root = join(base, "threads");
  await writeRun(root, { id: "2026-11-30-lunch", prompt: layered, modelLabels: ["Seedream 5.5 (KIE)"] });
  await writeRun(root, { id: "2026-11-30-dinner", prompt: layered, modelLabels: ["Midjourney V8.2"] });
  try {
    // When
    await exportThreadsFeed({ sourceDir: root, outDir: join(base, "plain"), exclusions: [] });
    await exportThreadsFeed({ sourceDir: root, outDir: join(base, "mpw"), exclusions: [], seedreamMpw: true });
    const read = async (name: string) => (JSON.parse(await readFile(join(base, name, "feed.json"), "utf8")) as { presets: { id: string; prompt: string; title: string; framing: unknown; people: unknown }[] }).presets;
    const plain = await read("plain");
    const mpw = await read("mpw");
    // Then
    assert.match(plain.find((p) => p.id === "2026-11-30-lunch")!.prompt, /## Pose/);
    assert.doesNotMatch(mpw.find((p) => p.id === "2026-11-30-lunch")!.prompt, /##|—/);
    assert.ok(mpw.find((p) => p.id === "2026-11-30-lunch")!.prompt.includes(SEEDREAM_IDENTITY));
    assert.match(mpw.find((p) => p.id === "2026-11-30-dinner")!.prompt, /## Pose/);
    assert.equal(mpw.find((p) => p.id === "2026-11-30-lunch")!.title, "레스토랑 필름 스냅");
    assert.equal(mpw.find((p) => p.id === "2026-11-30-lunch")!.people, 1);
    assert.equal(mpw.find((p) => p.id === "2026-11-30-lunch")!.framing, "upper");
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the export summary lists a broken Seedream sentence that is still in the feed", async () => {
  // Given
  const base = await mkdtemp(join(tmpdir(), "imggen2-seedream-broken-"));
  const root = join(base, "threads");
  const prompt = "A grainy film snapshot of a woman on a white sofa in a sunlit living room, a small 꼬마강아지 on the rug looking up at her.\n\n## Light\n창가 — Soft window light falls across the white sofa, the rug and the plain cream walls of the quiet room.";
  await writeRun(root, { id: "2026-11-29-lunch", prompt, modelLabels: ["Seedream 5.5 (KIE)"] });
  try {
    // When
    const summary = await exportThreadsFeed({ sourceDir: root, outDir: join(base, "mpw"), exclusions: [], seedreamMpw: true });
    // Then
    assert.deepEqual(summary.broken, [{ id: "2026-11-29-lunch", quotes: ["A grainy film snapshot of a woman on a white sofa in a sunlit living room, a small on the rug looking up at her."] }]);
    assert.match(formatExportReport(summary, "/out"), /깨진 문장 의심\) 1\n {2}2026-11-29-lunch: "A grainy film snapshot/);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
