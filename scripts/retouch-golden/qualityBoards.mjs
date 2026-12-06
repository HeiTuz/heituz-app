// Q1 comparison boards (plan heituz-mobile-m1-engine-plan-20261126.md 8.2 Q1, canonical design ED-13, Q31, Q38, Q39):
// the current TypeScript web engine renders every ED-13 key at its slider ends over local samples, and this script
// packs the renders into labeled side-by-side boards plus a machine measurement (min jacobian per warp key) for the
// human judgement. It makes no generation call and no external connection: the photos are the repo originals and the
// measurement record's generated results, the detections are the packed .detect.bin files, and the page runs on
// loopback only (the same SwiftShader harness as packRender.mjs, which this script mirrors without touching it).
//
// Run: scripts/isolated.sh env IMGGEN2_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//       node --import tsx scripts/retouch-golden/qualityBoards.mjs [--only SUBSTRING] [--samples-home DIR]
// 전체 결과는 ~/exports/heituz-mobile-m1/q1/, 부분 실행은 매번 새 임시 폴더에 쓴다.
//   renders/<id>.png                   every single render, kept for re-assembly and inspection
//   boards/ED13-face/<photo>/<key>.png baseline | -end | +end per key
//   boards/ED13-body/<photo>/<key>.png baseline | -end | +end (unipolar keys have no -end: 0 is the baseline)
//   boards/smooth/juri-frontal.png     baseline | smooth 100
//   boards/Q31/<photo>.png             baseline | skin scope face | skin scope all (two-person photos)
//   boards/Q38/<photo>.png             no auto | levels | grayworld | combo
//   measurements.json, 측정결과.md (auto-generated measurement summary)
// The boards prepare the Q1 judgement; every verdict stays unapproved until a human signs it off (ED-13/Q39).
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { DEFAULT_RECIPE, normalizeBody } from "../../ui/src/lib/retouch/recipe.ts";
import { DEFAULT_BODY, bodyBoundaries } from "../../ui/src/lib/retouch/bodyWarp.ts";
import { DEFAULT_SKIN } from "../../ui/src/lib/retouch/skinRecipe.ts";
import { withFaceValue } from "../../ui/src/lib/retouch/faceKeys.ts";
import { composeRecipeWarp } from "../../ui/src/lib/retouch/warpMap.ts";
import { FOLD_LIMIT, jacobianStats } from "./compareWarp.mjs";
import { decodeDetection, readDetectBin, sha256 } from "./detectBin.mjs";
import { writeMeasurementDoc } from "./qualityBoardsDoc.mjs";
import { createHarness, ROOT } from "./qualityBoardsHarness.mjs";
import { writeIndex } from "./qualityBoardsIndex.mjs";

const DETECT_MANIFEST = join(ROOT, "tests/fixtures/retouch-golden/detect-manifest.json");
const AUTO_LONG_SIDE = 512; // ED-2: the auto colour input is the long-edge-512 image, as in packRender.mjs.
const TILE_W = 340;
const LABEL_H = 36;

const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const ONLY = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
if (process.argv.includes("--only") && (!ONLY || ONLY.startsWith("--"))) throw new Error("--only에 사례 이름이 필요합니다");
if (ONLY && process.argv.includes("--docs-only")) throw new Error("부분 측정과 전체 문서 갱신은 따로 실행하세요");
const fullOutput = join((process.env.HOME ?? ""), "exports/heituz-mobile-m1/q1");
const OUT = ONLY ? mkdtempSync(fullOutput + "-subset-") : fullOutput;
const SAMPLES_HOME = arg("--samples-home", (process.env.HOME ?? ""));

// ED-13 targets: the hidden face keys. The list is the canonical design's own table (section 6.5): eyeballSize; lipMShape, upperLip, lowerLip, smile;
// faceSymmetry, eyeLevel, eyeBalance; neckLeft, neckRight; doubleChin, cheekPlump, foreheadPlump, headZoom,
// faceHighlight = 15 keys. Cross-checked against the current source (portraitVisibleKeys.ts): the first eleven are
// hidden there too, but doubleChin, cheekPlump, foreheadPlump and faceHighlight sit in the panel's portrait tab —
// the canonical table still counts them as hidden, so the board follows the canonical list and the discrepancy is
// reported in the guide. lipMShape and eyeBalance stay in the board (they are judged, never dropped: D-facekeys).
const FACE_BOARD_KEYS = ["eyeballSize", "lipMShape", "upperLip", "lowerLip", "smile", "faceSymmetry", "eyeLevel",
  "eyeBalance", "neckLeft", "neckRight", "doubleChin", "cheekPlump", "foreheadPlump", "headZoom", "faceHighlight"];
// Frontal (juri, xiaolan), the two-person generated A6, and the 3/4 closeups A2·B2 (composition of the 12 generated
// samples: measurement record 3.6, naming in the design's terms
// section: "2 = 3/4 클로즈업"). B2 has no pose (design 6.6) — the face keys need only the face detection.
// A1 and B1 (frontal closeups) complete the reuse of all 12 generated samples (canonical 14.2: the M0 generated 12
// are reused as is, no generation call).
const FACE_PHOTOS = ["juri-frontal", "xiaolan-frontal", "A6", "A2", "B2", "A1", "B1"];

// The canonical body 15 (design 6.5 rows 길이(5)·상체(6)·폭·하체(4): torso, neckLength, waistLength, height, legs /
// shoulder, trapezius, neckWidth, chest, arm, waistContour / bodyWidth, pelvis, thigh, shank) plus headSize — a
// body panel slider (RetouchWaistGroup.tsx) added after the canonical table, kept so the board covers the panel as
// it is. Unipolar keys have no separate low-end render: their 0 is the baseline.
const BODY_KEYS = [
  { key: "torso", min: -1, max: 1 }, { key: "neckLength", min: -1, max: 1 }, { key: "waistLength", min: -1, max: 1 },
  { key: "headSize", min: -1, max: 1 }, { key: "bodyWidth", min: -1, max: 1 }, { key: "chest", min: -1, max: 1 },
  { key: "thigh", min: -1, max: 1 }, { key: "shank", min: -1, max: 1 }, { key: "arm", min: -1, max: 1 },
  { key: "waistContour", min: -1, max: 1 },
  { key: "height", min: 0, max: 1 }, { key: "legs", min: 0, max: 1 }, { key: "shoulder", min: 0, max: 1 },
  { key: "trapezius", min: 0, max: 1 }, { key: "neckWidth", min: 0, max: 1 }, { key: "pelvis", min: 0, max: 1 },
];
// The standing/seated repo photos plus the generated full-body samples (A4, A5, B4, B5, poses verified in the packed
// detections) — ED-13 asks for generated results among the M1 samples, and these four are the only generated
// full-body ones. B3 (upper body) gets only its named Q39 arm case above, not the full body lane.
const BODY_PHOTOS = ["juri-fullbody-standing", "juri-fullbody-seated", "A4", "A5", "B4", "B5"];

const Q31_PHOTOS = ["A6", "B6"]; // the two-person upper-body photos of the measurement record
// The four repo photos are the Q38 decision set (user request); A3·B3 stay as generated-style extras.
const Q38_PHOTOS = ["juri-frontal", "juri-fullbody-standing", "juri-fullbody-seated", "xiaolan-frontal", "A3", "B3"];

const escapeXml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const labelSvg = (text, width) => Buffer.from(
  "<svg xmlns='http://www.w3.org/2000/svg' width='" + width + "' height='" + LABEL_H + "'>" +
  "<rect width='100%' height='100%' fill='#1d1d1f'/>" +
  "<text x='10' y='25' font-family='Menlo, monospace' font-size='17' fill='#ffffff'>" + escapeXml(text) + "</text></svg>");

/** One board PNG: frames side by side under a per-frame label bar, white background, tallest frame wins. */
async function boardPng(frames) {
  const tiles = [];
  let tileH = 0;
  for (const frame of frames) {
    const resized = await sharp(frame.png).resize({ width: TILE_W }).png().toBuffer();
    const { height } = await sharp(resized).metadata();
    tileH = Math.max(tileH, height);
    tiles.push(resized);
  }
  const rowH = tileH + LABEL_H;
  const composites = [];
  for (let index = 0; index < tiles.length; index += 1) {
    const left = index * TILE_W;
    const padded = await sharp(tiles[index]).extend({ top: LABEL_H, background: "#1d1d1f" }).toBuffer();
    composites.push({ input: padded, left, top: 0 });
    composites.push({ input: labelSvg(frames[index].label, TILE_W), left, top: 0 });
  }
  return sharp({ create: { width: TILE_W * frames.length, height: rowH, channels: 3, background: "#ffffff" } })
    .composite(composites).png().toBuffer();
}

/** A default recipe for one photo: body boundaries from the packed detection, everything else default. */
function baseRecipe(detection) {
  const recipe = structuredClone(DEFAULT_RECIPE);
  const boundaries = detection?.poses?.[0] ? bodyBoundaries(detection.poses[0]) : null;
  recipe.body = normalizeBody({ ...DEFAULT_BODY, ...(boundaries ?? {}) });
  return recipe;
}

/** Node-side warp of the exact render recipe, for the ED-13 jacobian measurement. */
function measureWarp(recipe, detection) {
  try {
    const map = composeRecipeWarp(recipe, detection);
    if (!map) return { minJacobian: null, foldCells: null, refused: "no map (neutral or refused)" };
    const { minJacobian, foldCells } = jacobianStats(map);
    // Where the folds sit (fractions of the map) — the review asked for locations, not just counts.
    let foldX = null, foldY = null;
    if (foldCells) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      const at = (x, y, axis) => map.data[(y * map.width + x) * 2 + axis];
      for (let y = 1; y < map.height - 1; y += 1) for (let x = 1; x < map.width - 1; x += 1) {
        const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * map.width / 2, xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * map.height / 2;
        const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * map.width / 2, yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * map.height / 2;
        if (xx * yy - xy * yx <= FOLD_LIMIT) {
          minX = Math.min(minX, x / map.width); maxX = Math.max(maxX, x / map.width);
          minY = Math.min(minY, y / map.height); maxY = Math.max(maxY, y / map.height);
        }
      }
      foldX = [minX, maxX].map((v) => Math.round(v * 100) / 100);
      foldY = [minY, maxY].map((v) => Math.round(v * 100) / 100);
    }
    return { minJacobian, foldCells, ...(foldX ? { foldX, foldY } : {}), refused: null };
  } catch (error) {
    return { minJacobian: null, foldCells: null, refused: String(error.message).slice(0, 200) };
  }
}

async function renderCase(harness, detection, build) {
  const recipe = baseRecipe(detection);
  build(recipe);
  const png = await harness.call("renderPng", { recipe });
  return { recipe, png: Buffer.from(png.png, "base64"), width: png.width, height: png.height };
}

/** Fraction of changed pixels on the left and the right half (a >2/255 channel change counts) — Q31's person-label
 * check from the review: person 0 must change the left side, person 1 the right side. */
async function halfChange(baselinePng, renderedPng) {
  const [a, b] = await Promise.all([
    sharp(baselinePng).raw().toBuffer({ resolveWithObject: true }),
    sharp(renderedPng).raw().toBuffer({ resolveWithObject: true }),
  ]);
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) return { comparable: false };
  let left = 0, right = 0;
  const halfW = Math.floor(a.info.width / 2);
  for (let y = 0; y < a.info.height; y += 1) for (let x = 0; x < a.info.width; x += 1) {
    const i = (y * a.info.width + x) * a.info.channels, j = (y * b.info.width + x) * b.info.channels;
    let diff = 0;
    for (let c = 0; c < 3 && diff < 3; c += 1) diff = Math.max(diff, Math.abs(a.data[i + c] - b.data[j + c]));
    if (diff > 2) {
      if (x < halfW) left += 1;
      else right += 1;
    }
  }
  const pixels = a.info.width * a.info.height;
  return { comparable: true, left: +(left / pixels).toFixed(4), right: +(right / pixels).toFixed(4) };
}

/** Photo list from the detect manifest: id -> absolute path (repo-relative or ~-relative), sha256 verified. */
function photoSources() {
  const manifest = JSON.parse(readFileSync(DETECT_MANIFEST, "utf8"));
  if (manifest.format !== "imggen2.retouchGolden.detect.v1") throw new Error("detect manifest format " + manifest.format);
  const sources = new Map();
  for (const sample of manifest.samples) {
    if (sample.source.startsWith("derived ")) continue; // a derived copy (EXIF-rotation probe) has no source path
    const source = sample.source.startsWith("~") ? SAMPLES_HOME + sample.source.slice(1) : resolve(ROOT, sample.source);
    const bytes = readFileSync(source);
    if (sample.sourceSha256 && sha256(bytes) !== sample.sourceSha256) throw new Error(sample.id + ": source sha256 differs from detect-manifest.json");
    sources.set(sample.id, { path: source, sha256: sha256(bytes) });
  }
  return sources;
}

const wanted = (id) => !ONLY || id.includes(ONLY);

/** Every render of one photo: the case list is derived per lane from the constants above. */
function casesForPhoto(photo) {
  const cases = [];
  if (FACE_PHOTOS.includes(photo)) for (const key of FACE_BOARD_KEYS) for (const end of [-100, 100]) {
    cases.push({ id: "face-" + photo + "-" + key + "-" + end, lane: "ED13-face", key, group: key + " " + (end > 0 ? "+" : "") + end,
      build: (recipe) => { recipe.face = withFaceValue(recipe.face, key, end); } });
  }
  if (BODY_PHOTOS.includes(photo)) for (const item of BODY_KEYS) {
    if (item.min < 0) cases.push({ id: "body-" + photo + "-" + item.key + "--end", lane: "ED13-body", key: item.key, group: item.key + " " + item.min * 100,
      build: (recipe) => { recipe.body = normalizeBody({ ...recipe.body, [item.key]: item.min,
        ...(item.key === "waistContour" ? { waistContourVersion: 1, waistContourLeft: item.min, waistContourRight: item.min } : {}) }); } });
    cases.push({ id: "body-" + photo + "-" + item.key + "-+end", lane: "ED13-body", key: item.key, group: item.key + " +" + item.max * 100,
      build: (recipe) => { recipe.body = normalizeBody({ ...recipe.body, [item.key]: item.max,
        ...(item.key === "bodyWidth" ? { bodyWidthVersion: 2 } : {}),
        ...(item.key === "waistContour" ? { waistContourVersion: 1, waistContourLeft: item.max, waistContourRight: item.max } : {}) }); } });
  }
  // Q39's named arm cases: the upper-body generated samples with the known large arm displacement (design 6.6).
  // B3 is the canonical one; A3 is the review-added control (its fold sits at the bottom edge, y 0.95-1.00).
  if (photo === "B3" || photo === "A3") for (const end of [-1, 1]) cases.push({ id: "q39-" + photo + "-arm-" + (end > 0 ? "+end" : "-end"),
    lane: "Q39-arm", key: "arm", group: "arm " + (end > 0 ? "+" : "") + end * 100,
    build: (recipe) => { recipe.body = normalizeBody({ ...recipe.body, arm: end }); } });
  if (photo === "juri-frontal") cases.push({ id: "smooth-juri-frontal-100", lane: "smooth", key: "smooth", group: "smooth 100",
    build: (recipe) => { recipe.skin = { ...DEFAULT_SKIN, smooth: 100 }; } });
  // Q31: the engine's scope paths are (a) one selected person's face and (b) all segmented skin. Option (c)
  // "per-face analysis" has no engine path; the closest the current engine can show is one render per person plus
  // the all-skin render side by side (the guide says so explicitly).
  if (Q31_PHOTOS.includes(photo)) {
    for (const selected of [0, 1]) {
      cases.push({ id: "q31-" + photo + "-face" + selected, lane: "Q31", key: "face-" + selected,
        group: "skin tone 60, person " + (selected + 1) + " face",
        build: (recipe) => { recipe.skin = { ...DEFAULT_SKIN, tone: 60, scope: "face", selected }; } });
    }
    cases.push({ id: "q31-" + photo + "-all", lane: "Q31", key: "all", group: "skin tone 60, scope all",
      build: (recipe) => { recipe.skin = { ...DEFAULT_SKIN, tone: 60, scope: "all" }; } });
  }
  return cases.filter((entry) => wanted(entry.id));
}

const fileStats = (buffer) => ({ bytes: buffer.length, sha256: sha256(buffer) });
const pngPath = (id) => join(OUT, "renders", id + ".png");

async function main() {
  const sources = photoSources();
  const photos = [...new Set([...FACE_PHOTOS, ...BODY_PHOTOS, ...Q31_PHOTOS, ...Q38_PHOTOS, "B3"])]
    .filter((photo) => wanted(photo) || casesForPhoto(photo).length > 0 || (Q38_PHOTOS.includes(photo) && wanted("q38-" + photo)));
  mkdirSync(join(OUT, "renders"), { recursive: true });
  const harness = await createHarness();
  const measurements = { format: "imggen2.heituz.q1.qualityBoards.v1", verdict: "unapproved - human judgement pending", photos: {}, cases: [], q38: {} };
  try {
    for (const photo of photos) await runPhoto(harness, sources, measurements, photo);
  } finally {
    await harness.close();
  }
  measurements.externalRequests = harness.external;
  await assembleBoards(measurements);
  for (const q38 of Object.values(measurements.q38)) q38.frames = q38.frames.map(({ label, bytes, sha256 }) => ({ label, bytes, sha256 }));
  writeFileSync(join(OUT, "measurements.json"), JSON.stringify(measurements, null, 2));
  writeMeasurementDoc(measurements, { out: OUT });
  // A --only run is a scratch subset: never overwrite the full-run docs/index or prune renders (review point 5).
  if (ONLY) {
    console.log("부분 실행 결과", OUT);
    return;
  }
  await writeIndex(measurements, { out: OUT, escapeXml, foldLimit: FOLD_LIMIT });
  await pruneStaleRenders(measurements);
  console.log("cases: " + measurements.cases.length + ", external requests: " + harness.external.length);
}

/** Drop stale render files from earlier runs or renamed cases: measurements.json is the index of what exists. */
async function pruneStaleRenders(measurements) {
  const recorded = new Set([...measurements.cases.map((entry) => entry.id),
    ...Object.keys(measurements.photos).map((photo) => "baseline-" + photo),
    ...Object.keys(measurements.q38).flatMap(photo => ["q38-" + photo + "-levels", "q38-" + photo + "-grayworld", "q38-" + photo + "-combo"])]);
  for (const file of await readdir(join(OUT, "renders"))) {
    const id = file.replace(/\.png$/, "");
    if (!recorded.has(id)) {
      unlinkSync(join(OUT, "renders", file));
      console.log("removed stale render " + file);
    }
  }
}

/** One photo: boot, pin the detection, the baseline render, then every wanted case and the Q38 auto frames. */
async function runPhoto(harness, sources, measurements, photo) {
  const source = sources.get(photo);
  if (!source) throw new Error("unknown photo " + photo);
  const info = await harness.boot(source.path, basename(source.path));
  const detection = decodeDetection(readDetectBin(photo).bytes, photo);
  // Pin the page's detection to the packed .detect.bin so the rendered maps and the Node-side jacobian
  // measurement read the same detection (review point 4: render used the live worker detection).
  await harness.call("setFixedDetection", detection);
  measurements.photos[photo] = { source: source.path, sourceSha256: source.sha256, faces: info.faces, poses: info.poses };
  const baseline = await renderCase(harness, detection, () => {});
  writeFileSync(pngPath("baseline-" + photo), baseline.png);
  const cases = casesForPhoto(photo);
  for (const entry of cases) await recordCase(harness, detection, measurements, photo, baseline, entry);
  if (Q38_PHOTOS.includes(photo) && wanted("q38-" + photo)) await runQ38(harness, measurements, photo, detection, baseline);
  console.log("done " + photo + ": " + cases.length + " cases");
}

/** One case: render, measure, and record it — the review-point-2 no-change classification stays per case. */
async function recordCase(harness, detection, measurements, photo, baseline, entry) {
  const rendered = await renderCase(harness, detection, entry.build);
  const warpLane = entry.lane === "ED13-face" || entry.lane === "ED13-body" || entry.lane === "Q39-arm";
  const record = { id: entry.id, lane: entry.lane, photo, key: entry.key, group: entry.group,
    effective: entry.lane === "ED13-face" ? rendered.recipe.face.values[entry.key] : warpLane ? rendered.recipe.body[entry.key] : null,
    warp: warpLane ? measureWarp(rendered.recipe, detection) : null,
    render: { path: pngPath(entry.id), ...fileStats(rendered.png) }, size: [rendered.width, rendered.height],
    identicalToBaseline: rendered.png.equals(baseline.png) };
  // Separate the two kinds of no-change renders (review point 2): a unipolar key clamped to 0 is the
  // engine's intended baseline, but a render identical to the baseline while the requested value survived
  // (effective != 0) means the engine did not apply it — flagged for the human, never auto-classified as OK.
  if (record.identicalToBaseline && entry.lane !== "Q31" && entry.lane !== "Q38") {
    if (record.effective === 0) record.clampedToBaseline = true;
    else record.unappliedSuspect = true;
  }
  if (entry.lane === "Q31") record.sideChange = await halfChange(baseline.png, rendered.png);
  measurements.cases.push(record);
  writeFileSync(pngPath(entry.id), rendered.png);
}

/** The Q38 auto-colour frames for one photo: levels, grayworld, then the combo (ED-2 long side 512). */
async function runQ38(harness, measurements, photo, detection, baseline) {
  const auto = {
    levels: await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "levels" }),
    grayworld: await harness.call("autoValues", { longSide: AUTO_LONG_SIDE, algo: "grayworld" }),
  };
  const q38 = { auto, frames: [{ label: photo + " no auto", png: baseline.png, ...fileStats(baseline.png) }] };
  for (const algo of ["levels", "grayworld"]) {
    const rendered = await renderCase(harness, detection, (recipe) => {
      if (algo === "levels") recipe.levels = { ...recipe.levels, rgb: { ...recipe.levels.rgb, ...auto.levels.levels } };
      if (algo === "grayworld") recipe.color = { ...recipe.color, ...auto.grayworld.color };
    });
    const id = "q38-" + photo + "-" + algo;
    writeFileSync(pngPath(id), rendered.png);
    q38.frames.push({ label: photo + " auto " + algo, png: rendered.png, ...fileStats(rendered.png) });
  }
  const comboRecipe = baseRecipe(detection);
  comboRecipe.color = { ...comboRecipe.color, ...auto.grayworld.color };
  const combo = await harness.call("comboLevels", { recipe: comboRecipe });
  comboRecipe.levels = { ...comboRecipe.levels, rgb: combo.levels };
  const comboPng = await harness.call("renderPng", { recipe: comboRecipe });
  const comboBuffer = Buffer.from(comboPng.png, "base64");
  const comboId = "q38-" + photo + "-combo";
  writeFileSync(pngPath(comboId), comboBuffer);
  q38.frames.push({ label: photo + " auto combo", png: comboBuffer, ...fileStats(comboBuffer) });
  q38.auto.combo = { levels: combo.levels, diag: combo.diag };
  measurements.q38[photo] = q38;
}


/** Reads the packed single renders back and writes one labeled board per key (and per Q31 photo). */
async function assembleBoards(measurements) {
  measurements.boards = [];
  for (const photo of Object.keys(measurements.photos)) {
    const baselinePng = readFileSync(pngPath("baseline-" + photo));
    const photoCases = measurements.cases.filter((entry) => entry.photo === photo);
    const lanes = [...new Set(photoCases.map((entry) => entry.lane))];
    for (const lane of lanes) {
      const laneCases = photoCases.filter((entry) => entry.lane === lane);
      if (lane === "Q31") {
        const dir = join(OUT, "boards", "Q31");
        mkdirSync(dir, { recursive: true });
        const frames = [{ label: photo + " baseline", png: baselinePng },
          ...laneCases.map((entry) => ({ label: photo + " " + entry.group, png: readFileSync(entry.render.path) }))];
        const board = await boardPng(frames);
        writeFileSync(join(dir, photo + ".png"), board);
        measurements.boards.push({ path: join("boards", "Q31", photo + ".png"), ...fileStats(board) });
        continue;
      }
      for (const key of [...new Set(laneCases.map((entry) => entry.key))]) {
        const dir = join(OUT, "boards", lane, photo);
        mkdirSync(dir, { recursive: true });
        const frames = [{ label: photo + " baseline", png: baselinePng },
          ...laneCases.filter((entry) => entry.key === key).map((entry) => ({ label: photo + " " + entry.group, png: readFileSync(entry.render.path) }))];
        const board = await boardPng(frames);
        writeFileSync(join(dir, key + ".png"), board);
        measurements.boards.push({ path: join("boards", lane, photo, key + ".png"), ...fileStats(board) });
      }
    }
  }
  for (const [photo, q38] of Object.entries(measurements.q38)) {
    const dir = join(OUT, "boards", "Q38");
    mkdirSync(dir, { recursive: true });
    const board = await boardPng(q38.frames);
    writeFileSync(join(dir, photo + ".png"), board);
    measurements.boards.push({ path: join("boards", "Q38", photo + ".png"), ...fileStats(board) });
  }
}

if (process.argv.includes("--docs-only")) {
  // Regenerate only the measurement summary from the packed measurements.json (no renders, no browser).
  writeMeasurementDoc(JSON.parse(readFileSync(join(OUT, "measurements.json"), "utf8")), { out: OUT });
  await writeIndex(JSON.parse(readFileSync(join(OUT, "measurements.json"), "utf8")), { out: OUT, escapeXml });
  console.log("measurement doc regenerated");
} else {
  main().catch((error) => { console.error(error); process.exit(1); });
}
