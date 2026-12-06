// ED-2 fourSlider 웹 기준(스크립트 격리 실행: scripts/isolated.sh env IMGGEN2_CHROMIUM=... node --import tsx 이 파일).
// iOS 비교에 쓰는 브라우저(SwiftShader WebGL2, 루프백 전용) 기준 값과 렌더를 만든다. iOS 스테이징과
// 같은 17장(detect-manifest 원본 16 + chart24)에 대해 사진별로 다섯 프레임을 렌더한다.
//   ed2-<photo>-baseline.png    무보정(팩 검출의 신체 경계만 적용, 나머지는 기본값)
//   ed2-<photo>-levels.png      levels 후보 레시피
//   ed2-<photo>-grayworld.png   grayworld 후보 레시피
//   ed2-<photo>-combo.png       grayworld 색 + 실제 소형 렌더(STAGE_FULL)에서 다시 잰 combo levels
//   ed2-<photo>-fourSlider.png  colorParamsForSliders(fourSliderValues 슬라이더) 색 패치
// web-values.json에 후보 값과 PNG의 해시·바이트 수를 기록한다. 제품 모듈과의 차이가
// 0.095를 넘거나 필수 값이 없으면 종료 코드 1을 반환한다.
// 렌더는 데스크톱 실제 렌더러이고 값은 같은 후보 함수로 계산한다(측정 기록 포트 + 제품 모듈). 생성 호출 없음.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RECIPE, normalizeBody } from "../../ui/src/lib/retouch/recipe.ts";
import { DEFAULT_BODY, bodyBoundaries } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { decodeDetection, readDetectBin, sha256 } from "./detectBin.mjs";
import { createHarness } from "./qualityBoardsHarness.mjs";
import { ed2PhotoSources, moduleAutoValues } from "./compareAutoSliders.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DRIVER = join(dirname(fileURLToPath(import.meta.url)), "renderDriverAuto4.mjs");
const AUTO_LONG_SIDE = 512; // ED-2: 자동 색감 계산 입력은 packRender.mjs와 같은 장변 512다.
const GATE = 0.095; // ED-2: 자동 색감 값 허용 오차(골든 게이트와 같다).

const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const OUT = arg("--out", join(ROOT, "output", "retouch-golden", "ed2"));

const fileStats = (buffer) => ({ bytes: buffer.length, sha256: sha256(buffer) });

/** 사진 한 장의 기본 레시피: 팩 검출의 신체 경계만 적용하고 나머지는 기본값이다. */
function baseRecipe(detection) {
  const recipe = structuredClone(DEFAULT_RECIPE);
  const boundaries = detection?.poses?.[0] ? bodyBoundaries(detection.poses[0]) : null;
  recipe.body = normalizeBody({ ...DEFAULT_BODY, ...(boundaries ?? {}) });
  return recipe;
}

/** 사진 한 장을 측정한다: 부팅, 검출 고정, 네 후보 값, 다섯 프레임 렌더, 모듈 교차 대조. */
async function measurePhoto(harness, photo, source, crossChecks, outDir) {
  const info = await harness.boot(source.path, basename(source.path));
  const detection = await pinnedDetection(harness, photo);
  const base = baseRecipe(detection);
  const measured = await candidateValues(harness, base);
  const renders = await renderFrames(harness, photo, candidateRecipes(base, measured), outDir);
  const crossCheck = await crossCheckPhoto(source, measured, crossChecks);
  console.log("done", photo + ":", Object.keys(renders).length, "frames");
  return {
    source: source.path,
    sourceSha256: source.sha256,
    boot: { faces: info.faces, poses: info.poses },
    values: {
      levels: { levels: measured.levels.levels, diag: measured.levels.diag, size: measured.levels.size },
      grayworld: { color: measured.grayworld.color, diag: measured.grayworld.diag, size: measured.grayworld.size },
      combo: { levels: measured.combo.levels, diag: measured.combo.diag },
      fourSlider: { sliders: measured.fourSlider.sliders, color: measured.fourSlider.color, diag: measured.fourSlider.diag, size: measured.fourSlider.size },
    },
    renders,
    crossCheck,
  };
}

/** 팩 검출을 페이지에 고정한다. chart24는 검출 입력이 아니라서 팩 검출이 없다(경계 없음, 고정 없음). */
async function pinnedDetection(harness, photo) {
  try {
    const detection = decodeDetection(readDetectBin(photo).bytes, photo);
    await harness.call("setFixedDetection", detection);
    return detection;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return null;
  }
}

/** 네 후보의 웹 값을 잰다. combo는 측정 기록 t12 계약대로 grayworld 렌더 소형본에서 levels를 다시 잰다. */
async function candidateValues(harness, base) {
  const levels = await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "levels" });
  const grayworld = await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "grayworld" });
  const fourSlider = await harness.call("fourSliderValues", { longSide: AUTO_LONG_SIDE });
  const comboRecipe = { ...structuredClone(base), color: { ...base.color, ...grayworld.color } };
  const combo = await harness.call("comboLevels", { recipe: comboRecipe });
  comboRecipe.levels = { ...comboRecipe.levels, rgb: combo.levels };
  return { levels, grayworld, fourSlider, combo, comboRecipe };
}

/** 다섯 프레임의 최종 레시피다. fourSlider는 슬라이더 4개만 채우고 tint·exposure·levels는 항등이다. */
function candidateRecipes(base, measured) {
  return {
    baseline: base,
    levels: { ...structuredClone(base), levels: { ...base.levels, rgb: { ...base.levels.rgb, ...measured.levels.levels } } },
    grayworld: { ...structuredClone(base), color: { ...base.color, ...measured.grayworld.color } },
    fourSlider: { ...structuredClone(base), color: measured.fourSlider.slidersRecipe },
    combo: measured.comboRecipe,
  };
}

/** 다섯 프레임을 풀 크기로 렌더해 쓴다. 렌더는 데스크톱 실제 렌더러(WebGL2) 출력이다. */
async function renderFrames(harness, photo, recipes, outDir) {
  const renders = {};
  for (const [name, recipe] of Object.entries(recipes)) {
    const png = await harness.call("renderPng", { recipe });
    const buffer = Buffer.from(png.png, "base64");
    const id = "ed2-" + photo + "-" + name;
    const path = join(outDir, "web-renders", id + ".png");
    writeFileSync(path, buffer);
    renders[name] = { id, path, width: png.width, height: png.height, ...fileStats(buffer) };
  }
  return renders;
}

/** 교차 대조: 같은 사진 파일을 제품 모듈로 다시 계산해 웹 값과 비교한다. 필수키가 누락·비유한이면
 * 성공으로 세지 않고 실패로 센다(ED-2 게이트). 모듈 combo가 없는 사진(chart24)은 건너뜀으로 기록한다. */
async function crossCheckPhoto(source, measured, crossChecks) {
  const moduleValues = await moduleAutoValues(readFileSync(source.path));
  const diffs = {};
  const required = [
    ["levels", measured.levels.levels, moduleValues.candidates.levels.levelsRgb],
    ["grayworld", measured.grayworld.color, moduleValues.candidates.grayworld.color],
    ["fourSlider", measured.fourSlider.sliders, moduleValues.candidates.fourSlider.sliders],
    ...(moduleValues.candidates.combo ? [["combo", measured.combo.levels, moduleValues.candidates.combo.levelsRgb]] : []),
  ];
  if (!moduleValues.candidates.combo) {
    crossChecks.skipped += 5;
    diffs.combo = "module combo unavailable (chart24); the web STAGE_FULL small render value is the record";
  }
  for (const [name, web, node] of required) {
    for (const [key, webValue] of Object.entries(web)) {
      const nodeValue = node?.[key];
      if (typeof webValue !== "number" || !Number.isFinite(webValue) || typeof nodeValue !== "number" || !Number.isFinite(nodeValue)) {
        crossChecks.failures += 1;
        diffs[name + "/" + key] = "missing-or-nonfinite";
        continue;
      }
      const diff = Math.abs(webValue - nodeValue);
      diffs[name + "/" + key] = diff;
      crossChecks.checks += 1;
      crossChecks.maxDiff = Math.max(crossChecks.maxDiff, diff);
      if (diff > GATE) crossChecks.failures += 1;
    }
  }
  return diffs;
}

/** 결과를 기록하고 실패 수를 보고한다. 실패가 있으면 exit 1이다. */
function writeResult(photos, crossChecks) {
  const result = {
    format: "heituz.auto4.webValues.v1",
    engine: "desktop web RetouchRenderer on SwiftShader WebGL2, loopback (qualityBoardsHarness.mjs)",
    out: OUT,
    gate: { autoValueMaxDiff: GATE },
    crossChecks,
    photos,
  };
  const path = join(OUT, "web-values.json");
  writeFileSync(path, JSON.stringify(result, null, 1) + "\n");
  console.log("web values written:", path);
  console.log("cross-checks:", crossChecks.checks, "failures:", crossChecks.failures, "skipped:", crossChecks.skipped, "maxDiff:", crossChecks.maxDiff);
  if (crossChecks.failures > 0) {
    console.error("cross-check failures above the ED-2 gate:", crossChecks.failures);
    process.exitCode = 1;
  }
}

async function main() {
  const sources = ed2PhotoSources();
  mkdirSync(join(OUT, "web-renders"), { recursive: true });
  const harness = await createHarness({ driverPath: DRIVER });
  const photos = {};
  const crossChecks = { checks: 0, failures: 0, skipped: 0, maxDiff: 0 };
  try {
    for (const [photo, source] of sources) {
      photos[photo] = await measurePhoto(harness, photo, source, crossChecks, OUT);
    }
  } finally {
    await harness.close();
  }
  writeResult(photos, crossChecks);
}

await main();
