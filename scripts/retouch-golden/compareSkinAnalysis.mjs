// 시뮬레이터가 계산한 세 마스크 평면을 데스크톱 피부 분석과 대조한다.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [candidateDir, reportPath] = process.argv.slice(2);
if (!candidateDir || !reportPath) throw new Error("후보 결과 폴더와 보고서 경로가 필요합니다");
const fixture = fileURLToPath(new URL("../../tests/fixtures/retouch-golden/skin-manifest.json", import.meta.url));
const manifest = JSON.parse(await readFile(fixture, "utf8"));
const cases = [];
for (const photo of manifest.photos) {
  for (const ref of photo.analysis) {
    const id = [photo.id, ref.selected, ref.scope].join("-");
    const actual = JSON.parse(await readFile(join(candidateDir, id + ".analysis.json"), "utf8"));
    const failed = [];
    if (actual.id !== id || actual.scope !== ref.scope || actual.selected !== ref.selected) failed.push("선택 범위");
    for (const key of ["mask", "mask2", "mask3"]) {
      if (actual.hashes?.[key] !== ref.hashes[key]) failed.push(key);
    }
    const scalarDiffs = [ref.faceWidth - actual.faceWidth, ref.circleRatio - actual.circleRatio,
      ...ref.mean.map((value, i) => value - actual.mean?.[i])];
    if (scalarDiffs.some(diff => diff !== 0)) failed.push("얼굴 폭·평균 색·눈 밑 밝기 비율");
    cases.push({ id, failed, elapsedMs: actual.elapsedMs, scalarDiffs });
  }
}
const ok = cases.length > 0 && cases.every(sample => sample.failed.length === 0);
await writeFile(reportPath, JSON.stringify({ ok, cases }, null, 2) + "\n");
console.log("피부 분석 일치", cases.filter(sample => sample.failed.length === 0).length, "/", cases.length);
if (!ok) process.exitCode = 1;
