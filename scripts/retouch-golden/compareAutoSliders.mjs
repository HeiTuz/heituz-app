// ED-2 fourSlider 후보 비교, Node 쪽(스크립트 격리 실행: scripts/isolated.sh node --import tsx 이 파일).
// iOS 스테이징과 같은 17장(detect-manifest 원본 16 + render 매니페스트의 chart24)에 대해
// mobile/modules/render/color/autoColor.ts의 네 후보를 같은 장변 512 입력(webDownscaleRgba)에서 계산한다.
// 커밋된 자동 기준(r1 측정 세트)이 있는 사진은 render-manifest.json 기준값과 ED-2 값 게이트(0.095)로
// 대조한다. 필수키가 누락·비유한이면 성공으로 세지 않고 실패로 센다. 실패가 있으면 exit 1이다.
// 브라우저 기준 값과 렌더는 renderAuto4.mjs가 만들고, 이 파일은 iOS가 재측정할 제품 모듈 값을 낸다.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import sharp from "sharp";
import { sha256 } from "./detectBin.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RENDER_MANIFEST = join(ROOT, "tests/fixtures/retouch-golden/render-manifest.json");
const DETECT_MANIFEST = join(ROOT, "tests/fixtures/retouch-golden/detect-manifest.json");
const GATE = 0.095; // ED-2: 골든 게이트가 쓰는 자동 색감 값 허용 오차.

const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
export const OUT = arg("--out", join(ROOT, "output", "retouch-golden", "ed2"));
export const SAMPLES_HOME = arg("--samples-home", homedir()); // 격리 실행에서는 원본 사진이 있는 홈을 명시한다.

const { autoColor, AUTO_LONG_SIDE } = await import(join(ROOT, "mobile/modules/render/color/autoColor.ts"));
const { autoInputSize, webDownscaleRgba, grayworldSmallRgba, comboSmallRenderSize } = await import(
  join(ROOT, "mobile/modules/render/color/autoInput.ts")
);

/** 비교 사진 17장. sha256은 그 값들을 고정한 매니페스트와 대조해 검증한다. */
export function ed2PhotoSources() {
  const sources = new Map();
  for (const [manifestPath, format] of [
    [DETECT_MANIFEST, "imggen2.retouchGolden.detect.v1"],
    [RENDER_MANIFEST, "imggen2.retouchGolden.render.v1"],
  ]) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest.format !== format) throw new Error("manifest format " + manifest.format);
    for (const sample of [...(manifest.samples ?? []), ...(manifest.photos ?? [])]) {
      // EXIF 회전 조사 사본은 원본 파일이 없다. chart24는 아래에서 render 매니페스트 사진 목록으로 들어온다.
      if (!sample.source || sample.source.startsWith("derived ") || sample.id === "chart24") continue;
      if (sources.has(sample.id)) continue;
      const source = sample.source.startsWith("~") ? join(SAMPLES_HOME, sample.source.slice(1)) : resolve(ROOT, sample.source);
      const bytes = readFileSync(source);
      if (sample.sourceSha256 && sha256(bytes) !== sample.sourceSha256) throw new Error(sample.id + ": source sha256 differs from the manifest");
      sources.set(sample.id, { path: source, sha256: sha256(bytes) });
    }
  }
  const renderManifest = JSON.parse(readFileSync(RENDER_MANIFEST, "utf8"));
  const chart = renderManifest.photos.find((photo) => photo.id === "chart24");
  if (!chart) throw new Error("chart24 missing from the render manifest");
  const chartPath = chart.source.startsWith("~") ? join(SAMPLES_HOME, chart.source.slice(1)) : resolve(ROOT, chart.source);
  const chartBytes = readFileSync(chartPath);
  if (sha256(chartBytes) !== chart.sourceSha256) throw new Error("chart24: source sha256 differs from the render manifest");
  sources.set("chart24", { path: chartPath, sha256: sha256(chartBytes) });
  if (sources.size !== 17) throw new Error("expected the iOS staging's 17 photos, got " + sources.size);
  return sources;
}

/** 사진 한 장을 RGBA로 읽고 같은 ED-2 장변 512 입력에서 네 후보를 계산한다. */
export async function moduleAutoValues(bytes) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error("expected RGBA after ensureAlpha");
  const full = { rgba: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
  const size = autoInputSize(full.width, full.height);
  const downscaled = webDownscaleRgba(full.rgba, full.width, full.height, size.width, size.height);
  const input = { rgba: downscaled.rgba, width: size.width, height: size.height };
  const levels = autoColor(input, "levels");
  const grayworld = autoColor(input, "grayworld");
  const small = comboSmallRenderSize(full.width, full.height);
  const smallRgba = grayworldSmallRgba(full, {
    temperature: grayworld.color.temperature ?? 0,
    tint: grayworld.color.tint ?? 0,
    exposure: 0,
    contrast: 0,
    brightness: 0,
    saturation: 0,
  }, small.width, small.height);
  const combo = smallRgba
    ? autoColor({ ...input, grayWorldRenderRgba: smallRgba }, "combo")
    : null; // chart24: 원본이 소형 렌더 크기라 CPU 재현이 성립하지 않는다. 웹 STAGE_FULL 소형 렌더가 측정한다.
  const fourSlider = autoColor(input, "fourSlider");
  return {
    autoInput: { longSide: AUTO_LONG_SIDE, width: size.width, height: size.height },
    candidates: {
      levels: { levelsRgb: levels.levelsRgb, diag: levels.diag },
      grayworld: { color: grayworld.color, diag: grayworld.diag },
      combo: combo ? { color: combo.color, levelsRgb: combo.levelsRgb, diag: combo.diag } : null,
      fourSlider: { sliders: fourSlider.sliders, color: fourSlider.color, diag: fourSlider.diag },
    },
  };
}

/** 17장 중 r1 측정 세트의 커밋된 자동 기준이다(r1-<photo>-auto-<algo>). */
function manifestBaselines() {
  const manifest = JSON.parse(readFileSync(RENDER_MANIFEST, "utf8"));
  const baselines = new Map();
  for (const sample of manifest.samples) {
    const match = /^r1-(.+)-auto-(levels|grayworld|combo)$/.exec(sample.id);
    if (match && sample.auto?.baseline) baselines.set(match[1] + "/" + match[2], sample.auto.baseline);
  }
  return baselines;
}

const VALUE_KEYS = {
  levels: ["inBlack", "gamma", "inWhite"],
  grayworld: ["temperature", "tint"],
  combo: ["temperature", "tint", "inBlack", "gamma", "inWhite"],
};

/** 모듈 값과 매니페스트 기준의 차이다. levels 필드는 levelsRgb 표, 색 필드는 color 패치에서 읽는다.
 * 모듈 후보가 없거나 필수키가 누락·비유한이면 unavailable·failure로 기록해 성공으로 세지 않는다. */
function baselineDiff(candidates, baseline, algo, crossChecks) {
  if (!baseline) return null;
  if (!candidates[algo]) {
    return { unavailable: "module combo needs the web small render on this photo; renderAuto4.mjs measures it" };
  }
  const values = {};
  let maxDiff = 0;
  for (const key of VALUE_KEYS[algo]) {
    const holder = key === "temperature" || key === "tint" ? candidates[algo].color : candidates[algo].levelsRgb;
    const measured = holder?.[key];
    if (typeof measured !== "number" || !Number.isFinite(measured)) {
      crossChecks.failures += 1;
      values[key] = "missing-or-nonfinite";
      continue;
    }
    const diff = Math.abs(measured - baseline[key]);
    values[key] = diff;
    maxDiff = Math.max(maxDiff, diff);
  }
  return { values, maxDiff, withinGate: maxDiff <= GATE };
}

/** 사진 한 장을 계산하고 기준 대조를 매긴다. */
async function measurePhoto(photo, source, baselines, crossChecks) {
  const computed = await moduleAutoValues(readFileSync(source.path));
  const diff = {
    levels: baselineDiff(computed.candidates, baselines.get(photo + "/levels"), "levels", crossChecks),
    grayworld: baselineDiff(computed.candidates, baselines.get(photo + "/grayworld"), "grayworld", crossChecks),
    combo: baselineDiff(computed.candidates, baselines.get(photo + "/combo"), "combo", crossChecks),
  };
  for (const entry of Object.values(diff)) {
    if (!entry) continue;
    if (entry.unavailable) crossChecks.skipped += 1;
    else if (entry.withinGate === false) crossChecks.failures += 1;
    else if (entry.withinGate === true) crossChecks.checks += 1;
  }
  return { source: source.path, sourceSha256: source.sha256, ...computed, manifestBaselineDiff: diff };
}

/** 결과를 기록하고 실패 수를 보고한다. 실패가 있으면 exit 1이다. */
function writeResult(photos, crossChecks) {
  const result = {
    format: "heituz.auto4.moduleValues.v1",
    engine: "mobile/modules/render/color autoColor on webDownscaleRgba + grayworldSmallRgba (Node, scripts/isolated.sh)",
    out: OUT,
    gate: { autoValueMaxDiff: GATE, source: "compareRender.mjs ED-2 auto colour gate" },
    crossChecks,
    photos,
    summary: {
      photos: Object.keys(photos).length,
      manifestBaselineChecks: crossChecks.checks,
      manifestBaselineFailures: crossChecks.failures,
    },
  };
  const path = join(OUT, "module-values.json");
  writeFileSync(path, JSON.stringify(result, null, 1) + "\n");
  console.log("module values written:", path);
  console.log("baseline checks:", crossChecks.checks, "failures:", crossChecks.failures, "skipped:", crossChecks.skipped);
  if (crossChecks.failures > 0) {
    console.error("baseline failures above the ED-2 gate:", crossChecks.failures);
    process.exitCode = 1;
  }
}

async function main() {
  const sources = ed2PhotoSources();
  const baselines = manifestBaselines();
  mkdirSync(OUT, { recursive: true });
  const photos = {};
  const crossChecks = { checks: 0, failures: 0, skipped: 0 };
  for (const [photo, source] of sources) {
    photos[photo] = await measurePhoto(photo, source, baselines, crossChecks);
  }
  writeResult(photos, crossChecks);
}

const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (invokedDirectly) await main();
