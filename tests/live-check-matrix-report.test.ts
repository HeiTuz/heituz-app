import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildResultsDraft, buildReviewHtml, writeReview } from "../scripts/live-check/matrixReport.mjs";

// The reports are built from plain data (ledger lines and verdict lines): no server, no network.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-report-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const matrix = {
  date: "2026-10-14",
  rows: [
    { id: "A5", group: "A", label: "size 1824x1024 (16:9)", body: { provider: "oauth", size: "1824x1024", async: true }, fixtures: [], fixtureRole: null, beyondLimit: false },
    { id: "A39", group: "A", label: "색 타일 5장 | 참조", body: { size: "1024x1024" }, fixtures: ["tile-01", "photo-src.jpg"], fixtureRole: "references", beyondLimit: false },
    { id: "A40", group: "A", label: "<script>alert(1)</script> 참조 8장", body: {}, fixtures: ["tile-01"], fixtureRole: "references", beyondLimit: true },
    { id: "A41", group: "A", label: "참조 10장", body: {}, fixtures: [], fixtureRole: null, beyondLimit: true },
    { id: "C1", group: "C", label: "1.5 t2v 1:1", body: { model: "grok-imagine-video-1.5" }, fixtures: [], fixtureRole: null, beyondLimit: false },
    { id: "B1", group: "B", label: "아직 안 돌린 줄", body: {}, fixtures: [], fixtureRole: null, beyondLimit: false },
  ],
};
const result = (rowId: string, verdicts: string[], extra: Record<string, unknown> = {}) => ({ type: "row", phase: "result", rowId, group: matrix.rows.find((r) => r.id === rowId)!.group, status: "sent", final: true, verdicts, counted: { image: 1 }, ...extra });
const entries = [
  result("A5", ["accepted", "pass", "grade-match"]),
  result("A39", ["accepted", "accepted-only"]),
  result("A40", ["accepted", "pass"]),
  result("A41", ["refused"], { counted: {} }),
  result("C1", ["accepted", "judge-pending", "video-judge-deferred"], { counted: { video: 1 } }),
];
const records = [
  { rowId: "A5", verdicts: ["pass", "grade-match"], measures: { images: [{ w: 2234, h: 1254, longSide: 2234, tier: "1k" }], ratio: [{ e: 0.0003 }] }, files: [{ name: "a5.png", saved: "results/A5-1.png", bytes: 1234 }],
    calibration: { lane: "gpt", k: 1.2247, initial: 1.2246, drift: 0.0001, drifted: false } },
  { rowId: "A40", verdicts: ["pass"], measures: {}, files: [{ name: "a 40.png", saved: "results/A40-1.png", bytes: 9 }] },
  { rowId: "C1", verdicts: ["judge-pending", "video-judge-deferred"], error: "LIVE_CHECK_TOOL_MISSING: ffprobe" },
];

describe("review.html", () => {
  it("puts reference tiles and results side by side, links paths relative to the page, and escapes row text", () => {
    const html = buildReviewHtml({ matrix, records, fixturesRel: "fixtures", date: "2026-10-14" });
    assert.match(html, /<section id="A5">/);
    assert.match(html, /src="results\/A5-1\.png"/);
    assert.match(html, /src="results\/A40-1\.png"/);
    assert.match(html, /src="fixtures\/tile-01\.png"/, "a tile named without an extension is a png");
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /판정하지 못함: LIVE_CHECK_TOOL_MISSING: ffprobe/);
    assert.doesNotMatch(html, /id="B1"/, "a row that was never judged has no card");
    assert.match(html, /<span class="chip good">pass<\/span>/);
  });

  it("links a video result with a player and writes the page into the run folder", async () => {
    const dir = path.join(work, "run");
    mkdirSync(dir, { recursive: true });
    const line = { rowId: "C1", verdicts: ["pass"], measures: {}, files: [{ name: "v.mp4", saved: "results/C1-1.mp4", bytes: 5 }] };
    writeFileSync(path.join(dir, "verdicts.jsonl"), `${JSON.stringify(line)}\n`);
    const file = await writeReview({ matrix, outDir: dir, fixturesDir: path.join(dir, "fixtures"), date: "2026-10-14" });
    assert.equal(file, path.join(dir, "review.html"));
    assert.match(readFileSync(file, "utf8"), /<video controls preload="metadata" src="results\/C1-1\.mp4">/);
  });
});

describe("results draft", () => {
  const draft = buildResultsDraft({ matrix, entries, records, date: "2026-10-14" });

  it("summarizes counts, the measured k and the units counted against the approvals", () => {
    assert.match(draft, /^# GPT·Grok 옵션 실호출 검증 결과 \(2026-10-14, 초안\)/);
    assert.match(draft, /보낸 줄 5, 건너뜀 0, 폐기 0/);
    assert.match(draft, /통과 2, 실패 0, 수용만\(적용 미확인\) 1, 판정 보류 1/);
    assert.match(draft, /이미지 3장, 영상 1편/);
    assert.match(draft, /k_gpt = 1\.2247/);
  });

  it("lists one table per group that ran, with the measured size and the verdict words, and escapes pipes", () => {
    assert.match(draft, /### 묶음 A/);
    assert.match(draft, /### 묶음 C/);
    assert.doesNotMatch(draft, /### 묶음 B/, "a group with no ledger line has no table");
    assert.match(draft, /\| A5 \| size 1824x1024 \(16:9\) \| 2234×1254, 긴 변 2234, 1k, e=0\.0% \| accepted, pass, grade-match \|/);
    assert.match(draft, /색 타일 5장 \\\| 참조/);
  });

  it("names the app-limit candidates and the rows still open, and returns text only", () => {
    assert.match(draft, /## 앱 상한 변경 후보 \(★\)\n\n- A40:/);
    assert.doesNotMatch(draft.split("## 확인이 남은 줄")[0]!.split("## 앱 상한 변경 후보")[1]!, /A41/, "a refused row is no candidate");
    assert.match(draft, /- A39: accepted, accepted-only/);
    assert.match(draft, /- C1: accepted, judge-pending, video-judge-deferred/);
    assert.equal(typeof draft, "string");
  });
});
