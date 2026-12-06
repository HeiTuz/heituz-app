#!/usr/bin/env node
// 두 캡처 디렉터리의 같은 이름 PNG 를 짝지어 픽셀 차이를 센다. 이후 단계가 "화면 변화 0"을 확인하는 데 쓴다.
//
//   scripts/isolated.sh node scripts/ui/compare-captures.mjs <기준 디렉터리> <비교 디렉터리> [옵션]
//
//   --tolerance <n>   채널(R,G,B,A)별 차이가 n 이하면 같은 픽셀로 본다(기본 0, 엄격).
//   --diff-dir <dir>  차이가 있는 쌍마다 차이 이미지(차이 픽셀 빨강, 나머지는 흐리게)를 저장한다.
//   --json <file>     결과를 JSON 으로 저장한다.
//   --max-diff <n>    파일 하나의 허용 차이 픽셀 수(기본 0). 넘는 파일이 있으면 종료 코드 1.
//   --ignore-missing  한쪽에만 있는 파일을 실패로 보지 않는다(기본은 실패).
//   --filter <text>   이름에 text 가 들어간 파일만 비교한다.
//   --luma            채널 대신 Rec.709 휘도(0.2126R+0.7152G+0.0722B, 반올림)만 비교한다. 색조가 빠지고 밝기가 같은 전환(순회색)을 확인할 때 쓴다.
//
// 종료 코드: 0 = 모두 허용 범위, 1 = 허용 초과 또는 한쪽에만 있는 파일, 2 = 사용법 오류.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sharp = createRequire(join(repo, "package.json"))("sharp");

function parse(argv) {
  const opts = { tolerance: 0, maxDiff: 0, ignoreMissing: false, dirs: [], diffDir: null, json: null, filter: null, luma: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tolerance") opts.tolerance = Number(argv[++i]);
    else if (a === "--max-diff") opts.maxDiff = Number(argv[++i]);
    else if (a === "--diff-dir") opts.diffDir = resolve(argv[++i]);
    else if (a === "--json") opts.json = resolve(argv[++i]);
    else if (a === "--filter") opts.filter = argv[++i];
    else if (a === "--ignore-missing") opts.ignoreMissing = true;
    else if (a === "--luma") opts.luma = true;
    else if (a.startsWith("--")) { console.error(`알 수 없는 옵션: ${a}`); process.exit(2); }
    else opts.dirs.push(resolve(a));
  }
  if (opts.dirs.length !== 2 || !Number.isFinite(opts.tolerance) || !Number.isFinite(opts.maxDiff)) {
    console.error("사용법: compare-captures.mjs <기준 디렉터리> <비교 디렉터리> [--tolerance n] [--diff-dir d] [--json f] [--max-diff n] [--ignore-missing] [--filter text] [--luma]");
    process.exit(2);
  }
  return opts;
}

const pngs = (dir, filter) => readdirSync(dir).filter((f) => f.endsWith(".png") && (!filter || f.includes(filter))).sort();

async function decode(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const luma709 = (data, o) => Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);

export async function comparePair(fileA, fileB, tolerance = 0, diffOut = null, luma = false) {
  const a = await decode(fileA);
  const b = await decode(fileB);
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeMismatch: true, a: `${a.width}x${a.height}`, b: `${b.width}x${b.height}`, diffPixels: Math.max(a.width * a.height, b.width * b.height), totalPixels: a.width * a.height, maxChannelDelta: null };
  }
  const total = a.width * a.height;
  let diff = 0;
  let maxDelta = 0;
  const marked = diffOut ? Buffer.alloc(a.data.length) : null;
  for (let p = 0; p < total; p += 1) {
    const o = p * 4;
    let delta = 0;
    if (luma) delta = Math.abs(luma709(a.data, o) - luma709(b.data, o));
    else for (let c = 0; c < 4; c += 1) { const d = Math.abs(a.data[o + c] - b.data[o + c]); if (d > delta) delta = d; }
    if (delta > maxDelta) maxDelta = delta;
    const differs = delta > tolerance;
    if (differs) diff += 1;
    if (marked) {
      if (differs) { marked[o] = 255; marked[o + 1] = 0; marked[o + 2] = 0; marked[o + 3] = 255; }
      else { const gray = Math.round((a.data[o] + a.data[o + 1] + a.data[o + 2]) / 3); const faint = 128 + (gray >> 1); marked[o] = faint; marked[o + 1] = faint; marked[o + 2] = faint; marked[o + 3] = 255; }
    }
  }
  if (marked && diff > 0) await sharp(marked, { raw: { width: a.width, height: a.height, channels: 4 } }).png().toFile(diffOut);
  return { sizeMismatch: false, diffPixels: diff, totalPixels: total, maxChannelDelta: maxDelta };
}

export async function compareDirs(dirA, dirB, opts = {}) {
  const { tolerance = 0, diffDir = null, filter = null, luma = false } = opts;
  const namesA = pngs(dirA, filter), namesB = pngs(dirB, filter);
  const setB = new Set(namesB), setA = new Set(namesA);
  const rows = [];
  if (diffDir) mkdirSync(diffDir, { recursive: true });
  for (const name of namesA) {
    if (!setB.has(name)) continue;
    const result = await comparePair(join(dirA, name), join(dirB, name), tolerance, diffDir ? join(diffDir, `diff-${basename(name)}`) : null, luma);
    rows.push({ name, ...result });
  }
  return { rows, onlyInBase: namesA.filter((n) => !setB.has(n)), onlyInOther: namesB.filter((n) => !setA.has(n)) };
}

async function main() {
  const opts = parse(process.argv.slice(2));
  const [dirA, dirB] = opts.dirs;
  const report = await compareDirs(dirA, dirB, opts);
  const { rows, onlyInBase, onlyInOther } = report;
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`${pad("파일", 56)} ${pad("차이 픽셀", 10)} ${pad("전체", 9)} ${pad("최대 채널차", 11)}`);
  for (const r of rows) {
    const note = r.sizeMismatch ? ` 크기 다름 ${r.a} / ${r.b}` : "";
    console.log(`${pad(r.name, 56)} ${pad(r.diffPixels, 10)} ${pad(r.totalPixels, 9)} ${pad(r.maxChannelDelta ?? "-", 11)}${note}`);
  }
  for (const n of onlyInBase) console.log(`기준에만 있음: ${n}`);
  for (const n of onlyInOther) console.log(`비교에만 있음: ${n}`);
  const over = rows.filter((r) => r.diffPixels > opts.maxDiff);
  const missing = onlyInBase.length + onlyInOther.length;
  const totalDiff = rows.reduce((sum, r) => sum + r.diffPixels, 0);
  console.log(`\n쌍 ${rows.length}개, 차이 있는 쌍 ${rows.filter((r) => r.diffPixels > 0).length}개, 허용 초과 ${over.length}개, 차이 픽셀 합 ${totalDiff}, 한쪽에만 있는 파일 ${missing}개 (tolerance=${opts.tolerance}, max-diff=${opts.maxDiff}${opts.luma ? ", luma" : ""})`);
  if (opts.json) writeFileSync(opts.json, JSON.stringify({ base: dirA, other: dirB, tolerance: opts.tolerance, maxDiff: opts.maxDiff, luma: opts.luma, ...report }, null, 2));
  process.exit(over.length > 0 || (missing > 0 && !opts.ignoreMissing) ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
