// Compares the V4 save baseline against the harness save run (plan 8.2 V4, canonical design 6.9 saved-file
// row): the web packer's <id>.save.png and the harness probe's <id>.save.png per case, through the committed
// comparator's saved-file gate — compareRender.compareSample with savedFile: true (byte size equality, colour
// space tags under the renderProfile contract, and the per-pixel ΔE00 that is 0 on identical RGBA) — plus the
// probe receipt checks (rgba identity with the packer manifest, PNG sha256 match, PNG re-encode determinism).
//   scripts/isolated.sh node scripts/retouch-golden/compareSaveV4.mjs --mobile <save-results 복사본 경로>
//     [--save-dir DIR] [--report PATH]
// --save-dir 기본은 output/retouch-golden/save(packSaveV4.mjs 산출물)다. --mobile은 하네스
// <캐시>/save-results의 <id>.save.{png,jpg,json}을 복사해 온 폴더다. 저장 PNG가 없는 사례는 건너뛰지
// 않고 실패로 기록한다. Exit 0 when everything passes, 1 on any difference, 2 on a usage error.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSample } from "./compareRender.mjs";
import { sha256 } from "./detectBin.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const at = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? resolve(process.argv[index + 1]) : null;
};
const mobile = at("--mobile");
if (!mobile) {
  console.error("사용법: compareSaveV4.mjs --mobile <save-results 복사본 경로> [--save-dir DIR] [--report PATH]");
  process.exit(2);
}
const saveDir = at("--save-dir") ?? resolve(root, "output/retouch-golden/save");
const reportPath = at("--report");

const manifest = JSON.parse(readFileSync(join(saveDir, "cases.json"), "utf8"));
if (manifest.format !== "imggen2.retouchGolden.save.v1") throw new Error("저장 기준 형식을 확인하세요");

const reference = JSON.parse(readFileSync(join(root, "tests/fixtures/retouch-golden/save-manifest.json"), "utf8"));
const entries = Array.isArray(manifest.cases) ? manifest.cases : [];
const byId = new Map(entries.map(item => [item.id, item]));
const results = [];
let ok = entries.length === reference.cases.length && byId.size === entries.length;
for (const fixed of reference.cases) {
  const item = byId.get(fixed.id);
  if (!item || item.width !== fixed.width || item.height !== fixed.height ||
      item.rgbaSha256 !== fixed.rgbaSha256 || item.web?.sha256 !== fixed.pngSha256) {
    results.push({ id: fixed.id, ok: false, reasons: ["저장 기준 목록이 고정값과 다릅니다"] });
    ok = false;
    continue;
  }
  const webPngPath = join(saveDir, "web", `${item.id}.save.png`);
  const mobilePngPath = join(mobile, `${item.id}.save.png`);
  const missing = [existsSync(webPngPath) ? null : webPngPath, existsSync(mobilePngPath) ? null : mobilePngPath].filter(Boolean);
  if (missing.length) {
    ok = false;
    results.push({ id: item.id, ok: false, reasons: missing.map((path) => `missing file (${path})`) });
    continue;
  }
  const webPng = readFileSync(webPngPath);
  const mobilePng = readFileSync(mobilePngPath);
  const comparison = await compareSample(item.id, webPng, mobilePng, { savedFile: true });
  const receiptPath = join(mobile, `${item.id}.save.json`);
  let receipt = null;
  if (existsSync(receiptPath)) {
    try { receipt = JSON.parse(readFileSync(receiptPath, "utf8")); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  const receiptChecks = [];
  if (!receipt) receiptChecks.push("missing receipt");
  if (item.web?.sha256 !== sha256(webPng)) receiptChecks.push("baseline png sha256 differs from the packer manifest");
  if (receipt?.id !== item.id) receiptChecks.push("receipt case id differs from the packer manifest");
  if (receipt?.width !== item.width || receipt?.height !== item.height) receiptChecks.push("receipt dimensions differ from the packer manifest");
  if (receipt?.png?.bytes !== mobilePng.length) receiptChecks.push("receipt png byte size differs from the saved file");
  if (receipt?.rgbaSha256 !== item.rgbaSha256) receiptChecks.push("rgba sha256 differs from the packer manifest");
  if (receipt?.png?.sha256 !== sha256(mobilePng)) receiptChecks.push("receipt png sha256 differs from the saved file");
  if (receipt?.png?.reencodeEqual !== true) receiptChecks.push("probe PNG re-encode was not byte-equal");
  if (sha256(mobilePng) !== fixed.pngSha256) receiptChecks.push("저장 PNG가 데스크톱 기준 파일과 다릅니다");
  const mobileJpegPath = join(mobile, `${item.id}.save.jpg`);
  if (!existsSync(mobileJpegPath)) receiptChecks.push("missing jpeg");
  else {
    const mobileJpeg = readFileSync(mobileJpegPath);
    if (receipt?.jpeg?.sha256 !== sha256(mobileJpeg)) receiptChecks.push("receipt jpeg sha256 differs from the saved file");
    if (receipt?.jpeg?.bytes !== mobileJpeg.length) receiptChecks.push("receipt jpeg byte size differs from the saved file");
  }
  const entry = { id: item.id, ok: comparison.ok && receiptChecks.length === 0, comparison, receiptChecks };
  if (!entry.ok) ok = false;
  console.log(`[save-compare] ${item.id} ${entry.ok ? "PASS" : "FAIL"}${receiptChecks.length ? ` · ${receiptChecks.join(" · ")}` : ""}`);
  results.push(entry);
}
const report = { format: "imggen2.retouchGolden.saveCompare.v1", saveDir, mobile, ok, results };
if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(`[save-compare] exit ${ok ? 0 : 1}`);
if (!ok) process.exitCode = 1;
