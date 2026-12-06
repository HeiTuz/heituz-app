// The local board index (q1/index.html) for the Q1 boards: Q31, Q38 and Q39 first, then the fold-miss boards, then
// the ED-13 lanes grouped by photo and key. Links only — the page inlines CSS and loads no external resource. The
// verdict stays unapproved; the index links 판정안내.md for the rules. Split out of qualityBoards.mjs to keep that
// script under the 500-line budget.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLD_LIMIT } from "./compareWarp.mjs";

/** Every board path that contains a fold-miss case (min jacobian <= FOLD_LIMIT). */
const boardOf = (entry) => entry.lane === "Q31"
  ? "boards/Q31/" + entry.photo + ".png"
  : "boards/" + entry.lane + "/" + entry.photo + "/" + entry.key + ".png";

export async function writeIndex(measurements, { out, escapeXml, foldLimit = FOLD_LIMIT }) {
  const boards = measurements.boards.map(board => board.path).sort();
  const foldMisses = measurements.cases.filter((entry) => entry.warp && entry.warp.minJacobian !== null && entry.warp.minJacobian <= foldLimit);
  const foldBoardPaths = [...new Set(foldMisses.map(boardOf))];
  const missing = boards.filter(rel => !existsSync(join(out, rel))).concat(foldBoardPaths.filter(rel => !boards.includes(rel)));
  if (missing.length) throw new Error("index: missing board files " + missing.join(", "));
  const link = (rel, label) => "<li><a href=\"" + rel + "\">" + escapeXml(label ?? rel) + "</a></li>";
  const section = (title, items) => (items.length ? "<section><h2>" + escapeXml(title) + "</h2><ul>" + items.join("") + "</ul></section>" : "");
  const laneSections = ["ED13-face", "ED13-body"].flatMap((lane) => {
    const photos = [...new Set(boards.filter((rel) => rel.startsWith("boards/" + lane + "/")).map((rel) => rel.split("/")[2]))];
    return photos.map((photo) => ({ title: lane + " · " + photo,
      items: boards.filter((rel) => rel.startsWith("boards/" + lane + "/" + photo + "/"))
        .map((rel) => link(rel, rel.split("/")[3].replace(/\.png$/, ""))) }));
  });
  const html = "<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><title>Q1 비교판 색인 (판정 미승인)</title>"
    + "<style>body{font-family:system-ui,sans-serif;margin:2rem;max-width:60rem}h1{font-size:1.4rem}h2{font-size:1.1rem;margin:1.2rem 0 .4rem}"
    + ".verdict{background:#fff3cd;border:1px solid #d3a006;padding:.6rem .9rem;border-radius:6px}li{margin:.15rem 0}</style>"
    + "<h1>Q1 비교판 색인</h1>"
    + "<div class=\"verdict\">상태: <strong>판정 미승인</strong> — 사람 판정 대기. 처리 규칙은 <a href=\"판정안내.md\">판정안내.md</a>, 기계 측정은 <a href=\"측정결과.md\">측정결과.md</a>, 원본 데이터는 <a href=\"measurements.json\">measurements.json</a>"
    + " · 보드 " + boards.length + "장 / 렌더 사례 " + measurements.cases.length + "건 · 외부 자원 없음(링크만)</div>"
    + section("우선: Q31 두 사람 피부 범위", boards.filter((rel) => rel.startsWith("boards/Q31/")).map((rel) => link(rel)))
    + section("우선: Q38 자동 색감", boards.filter((rel) => rel.startsWith("boards/Q38/")).map((rel) => link(rel, rel.split("/")[2].replace(/\.png$/, ""))))
    + section("우선: Q39 상반신 arm (B3 + 검토 추가 A3)", boards.filter((rel) => rel.startsWith("boards/Q39-")).map((rel) => link(rel)))
    + section("접힘 기준 미달 " + foldMisses.length + "건 · 비교판 " + foldBoardPaths.length + "장", foldBoardPaths.map((rel) => link(rel, rel + " — " + foldMisses.filter((entry) => boardOf(entry) === rel).length + "사례")))
    + section("smooth", boards.filter((rel) => rel.startsWith("boards/smooth/")).map((rel) => link(rel)))
    + laneSections.map((group) => section(group.title, group.items)).join("")
    + "</html>";
  writeFileSync(join(out, "index.html"), html);
  return boards.length;
}
