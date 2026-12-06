// 레시피 사다리의 데스크톱 기준 렌더(설계 1부 D-6). 같은 사진, 같은 검출 패킷, 같은 편집 레시피(EditRecipe v1)로
// 데스크톱 엔진(헤드리스 Chromium SwiftShader, 루프백만)이 단계마다 낸 PNG와 그 레시피를 매니페스트에 고정한다.
//   scripts/isolated.sh env IMGGEN2_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     node --import tsx scripts/retouch-golden/packRecipe.mjs [--out DIR] [--manifest PATH] [--check]
//       [--detect-dir DIR] [--samples-home DIR] [--only id,id]
//   --out          기본 output/retouch-golden/recipe (<사례>-<단계>.render.png)
//   --manifest     기본 <out>/recipe-manifest.json
//   --detect-dir   <사진 id>.detect.bin이 있는 폴더. 기본 output/retouch-golden/detect(메인 체크아웃에서 만든 것을 가리켜도 된다)
//   --samples-home "~/" 사진 경로의 홈(isolated.sh는 임시 HOME을 주므로 실제 홈을 넘긴다). 기본 $HOME
//   --check        다시 만들어 매니페스트가 디스크의 파일과 바이트까지 같지 않으면 1로 끝낸다
// ui:build가 먼저 필요하다. 사다리: R0 항등, R1 워프, R2 +피부, R3 +수동 색, R4a +자동 levels, R4b +자동 fourSlider.
// 모바일 앱이 같은 레시피를 읽는 쪽은 stageRecipe.mjs와 mobile/engine-harness/recipeRenderProbe.ts다.
// 자동 값은 앱의 measure와 같은 경로(장변 512 웹 축소 -> autoColor -> softenAutoResult)를 Node에서 돌려 굳힌 숫자로 레시피에 넣는다.
// combo는 앱 measure가 쓰는 grayWorldRenderRgba를 만들지 않아 지원하지 않는다(levels·grayworld·fourSlider만).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { DETECT_DIR, decodeDetection, sha256 } from "./detectBin.mjs";
import { createRenderHarness } from "./packRender.mjs";
import { RECIPE_CASES, ladder } from "./recipeCases.mjs";
import { neutralEdit, readPortraitInfo } from "../../mobile/app/editModel.ts";
import { toEditRecipe, toRetouchRecipe } from "../../mobile/app/editRecipe.ts";
import { autoColor } from "../../mobile/modules/render/color/autoColor.ts";
import { autoInputSize, webDownscaleRgba } from "../../mobile/modules/render/color/autoInput.ts";
import { softenAutoResult } from "../../mobile/modules/render/color/softenAuto.ts";
import { DEFAULT_RECIPE } from "../../ui/src/lib/retouch/recipe.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const FORMAT = "imggen2.retouchGolden.recipe.v1";
const KNOWN_ABORTED_HOSTS = new Set(["odml.pa.googleapis.com"]); // MediaPipe 통계 전송은 막히고 기록된다(packRender와 같다).
// 검출 패킷의 출처 표기. 패킷 자체는 sha256으로 고정한다.
const DETECTION_FACTS = { backend: "mediapipe", version: "mediapipe.golden-detect-v1", topology: "mediapipe.face478-pose33" };

const fail = (message) => { throw new Error(message); };
const flag = (name) => process.argv.includes(name);
function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? resolve(process.argv[at + 1]) : fallback === null ? null : resolve(ROOT, fallback);
}

const samplesHome = arg("--samples-home", (process.env.HOME ?? ""));
const sourcePathOf = (source) => (source.startsWith("~") ? join(samplesHome, source.slice(1)) : resolve(ROOT, source));

/** 사진 sha256 기준값: 검출 매니페스트(사진 id) 또는 렌더 매니페스트(차트). 없으면 null이고 기록만 한다. */
function expectedHashes() {
  const read = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
  const detect = read("tests/fixtures/retouch-golden/detect-manifest.json").samples;
  const render = read("tests/fixtures/retouch-golden/render-manifest.json").photos;
  return new Map([...detect, ...render].filter((entry) => entry.sourceSha256).map((entry) => [entry.id, entry.sourceSha256]));
}

/** 앱 measure와 같은 자동 값: 전체 RGBA -> 장변 512 축소 -> 후보 -> 감쇠. 후보마다 한 번만 잰다. */
async function measureAuto(bytes, candidate) {
  if (candidate === "combo") fail("combo needs grayWorldRenderRgba, which packRecipe does not build");
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = autoInputSize(info.width, info.height);
  const input = webDownscaleRgba(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), info.width, info.height, size.width, size.height);
  return softenAutoResult(autoColor(input, candidate));
}

/** 한 사진의 사다리: 단계마다 레시피 -> 데스크톱 레시피 -> PNG. */
async function packPhoto(harness, entry, outDir, hashes) {
  const path = sourcePathOf(entry.source);
  const bytes = readFileSync(path);
  const sourceSha = sha256(bytes);
  if (hashes.has(entry.id) && hashes.get(entry.id) !== sourceSha) fail(`${entry.id}: source sha256 differs from the manifests`);
  const meta = await sharp(bytes).metadata();
  await harness.boot(path, basename(path), []);
  let packet = null;
  if (entry.detect) {
    const file = join(arg("--detect-dir", DETECT_DIR), `${entry.detect}.detect.bin`);
    if (!existsSync(file)) fail(`${entry.id}: ${file} is missing (pass --detect-dir)`);
    packet = readFileSync(file);
    await harness.call("setFixedDetection", decodeDetection(packet, entry.id));
  }
  const info = packet ? readPortraitInfo(packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength)) : null;
  const detection = packet ? { ...DETECTION_FACTS, packetSha256: sha256(packet) } : null;
  const source = { sha256: sourceSha, width: meta.width, height: meta.height, workingLongEdge: Math.max(meta.width, meta.height) };
  const autos = new Map();
  const samples = [];
  for (const { stage, edit } of ladder(entry, neutralEdit)) {
    if (edit.auto && !autos.has(edit.auto)) autos.set(edit.auto, await measureAuto(bytes, edit.auto));
    const recipe = toEditRecipe(edit, { source, detection, selectedFace: entry.selectedFace, auto: edit.auto ? autos.get(edit.auto) : null });
    const patch = toRetouchRecipe(recipe, { boundaries: info?.boundaries ?? null });
    const desktop = { ...DEFAULT_RECIPE, ...patch, skin: { ...DEFAULT_RECIPE.skin, ...patch.skin } };
    const png = await harness.call("renderPng", { recipe: desktop });
    const pngBytes = Buffer.from(png.png, "base64");
    const id = `${entry.id}-${stage}`;
    if (!flag("--check")) writeFileSync(join(outDir, `${id}.render.png`), pngBytes); // --check는 디스크의 기준 PNG를 건드리지 않는다.
    samples.push({ id, case: entry.id, stage, photo: entry.id, recipe, baselineSha256: sha256(pngBytes),
      render: { bytes: pngBytes.length, sha256: sha256(pngBytes), width: png.width, height: png.height } });
    console.log(`ok   ${id} (${png.width}x${png.height})`);
  }
  const photo = { id: entry.id, source: entry.source, sourceSha256: sourceSha, width: meta.width, height: meta.height,
    detect: packet ? { id: entry.detect, sha256: sha256(packet), bytes: packet.length } : null };
  return { photo, samples };
}

function manifestText(photos, samples) {
  const header = {
    generator: "scripts/retouch-golden/packRecipe.mjs",
    casesIn: "scripts/retouch-golden/recipeCases.mjs",
    ladder: "R0 identity, R1 warp, R2 +skin, R3 +manual color, R4a +auto levels, R4b +auto fourSlider (cumulative; a stage equal to the previous one is skipped)",
    recipe: "samples[].recipe is the exact EditRecipe v1 the mobile probe reads; the desktop render comes from toRetouchRecipe of the same recipe",
    auto: "auto numbers are frozen into the recipe (color = manual + filled, levels), measured by the app's own path in Node",
    pngFormat: "canvas toDataURL PNG (RGBA, sRGB) at the renderer's full outputHeight",
  };
  return `${JSON.stringify({ format: FORMAT, header, photos, samples }, null, 1)}\n`;
}

async function main() {
  const outDir = arg("--out", "output/retouch-golden/recipe");
  const manifestPath = arg("--manifest", null) ?? join(outDir, "recipe-manifest.json");
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;
  const cases = RECIPE_CASES.filter((entry) => !only || only.includes(entry.id));
  if (!cases.length) fail("no case selected");
  mkdirSync(outDir, { recursive: true });
  const hashes = expectedHashes();
  const harness = await createRenderHarness();
  const photos = [], samples = [];
  try {
    for (const entry of cases) {
      const done = await packPhoto(harness, entry, outDir, hashes);
      photos.push(done.photo);
      samples.push(...done.samples);
    }
    const blocked = harness.external.filter((url) => !KNOWN_ABORTED_HOSTS.has(new URL(url).hostname));
    if (blocked.length) fail(`external requests recorded: ${blocked.join(", ")}`);
  } finally {
    await harness.close();
  }
  const text = manifestText(photos, samples);
  mkdirSync(dirname(manifestPath), { recursive: true });
  if (flag("--check")) {
    const same = existsSync(manifestPath) && Buffer.compare(readFileSync(manifestPath), Buffer.from(text)) === 0;
    console.log(same ? "check: manifest is byte-identical" : "check: manifest differs from the file on disk");
    process.exit(same ? 0 : 1);
  }
  writeFileSync(manifestPath, text);
  console.log(`wrote ${samples.length} samples to ${outDir} and ${manifestPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
