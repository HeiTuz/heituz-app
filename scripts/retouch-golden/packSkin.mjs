// 데스크톱의 피부 7키 렌더와 분석 중간값을 따로 추출한다.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RECIPE } from "../../ui/src/lib/retouch/recipe.ts";
import { createRenderHarness } from "./packRender.mjs";
import { decodeDetection, readDetectBin, sha256 } from "./detectBin.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = resolve(process.argv[2] ?? join(root, "output/retouch-golden/skin"));
const photoHome = process.argv[3];
const check = process.argv[4] === "--check";
const inputs = JSON.parse(await readFile(join(root, "tests/fixtures/retouch-golden/detect-manifest.json"), "utf8"));
const levels = { smooth: [50, 100], sharpness: [50, 100], texture: [-100, 50, 100],
  shine: [50, 100], eyeBrightness: [50, 100], whitesCleanse: [50, 100], lipMakeup: [50, 100] };
const samples = [];
const photos = [];

async function saveAnalysis(harness, photo, selected, scope) {
  const base = await harness.call("skinReference", { selected, scope });
  const dir = join(out, "analysis", photo.id + "-" + selected + "-" + scope);
  await mkdir(dir, { recursive: true });
  const hashes = {};
  for (const name of ["raw", "mask", "mask2", "mask3"]) {
    const bytes = Buffer.from(base[name], "base64");
    hashes[name] = sha256(bytes);
    await writeFile(join(dir, name + ".rgba"), bytes);
    delete base[name];
  }
  return { selected, scope, ...base, hashes };
}

async function render(harness, photo, selected, scope, adjustment) {
  const suffix = Object.entries(adjustment).map(([key, value]) => key + "-" + value).join("-") || "original";
  const id = ["v3", photo.id, selected, scope, suffix].join("-");
  const skin = { ...DEFAULT_RECIPE.skin, selected, scope, ...adjustment };
  const frame = await harness.call("renderPng", { recipe: { ...DEFAULT_RECIPE, skin, selectedFace: selected } });
  const bytes = Buffer.from(frame.png, "base64");
  await writeFile(join(out, id + ".render.png"), bytes);
  samples.push({ id, photo: photo.id, selected, scope, adjustment, baselineSha256: sha256(bytes),
    width: frame.width, height: frame.height });
}

async function capture(harness, photo) {
  const path = photo.source.startsWith("~/") ? join(photoHome, photo.source.slice(2)) : resolve(root, photo.source);
  if (sha256(await readFile(path)) !== photo.sourceSha256) throw new Error("표본 해시 불일치 " + photo.id);
  await harness.boot(path, basename(path), []);
  const fixed = readDetectBin(photo.id);
  if (fixed.sha256 !== photo.bin.sha256) throw new Error("검출 해시 불일치 " + photo.id);
  const faces = await harness.call("setFixedDetection", decodeDetection(fixed.bytes, photo.id));
  if (faces !== photo.faceCount || !faces) throw new Error("얼굴 수 불일치 " + photo.id);
  const scopes = faces > 1 ? [[0, "face"], [1, "face"], [0, "all"]] : [[0, "face"]];
  const analysis = [];
  for (const [selected, scope] of scopes) {
    analysis.push(await saveAnalysis(harness, photo, selected, scope));
    await render(harness, photo, selected, scope, {});
    if (selected === 0 && scope === "face") {
      for (const [key, values] of Object.entries(levels)) {
        for (const value of values) await render(harness, photo, selected, scope, { [key]: value });
      }
    }
    await render(harness, photo, selected, scope, { smooth: 50, eyeBrightness: 50, texture: 50 });
  }
  photos.push({ id: photo.id, source: photo.source, sourceSha256: photo.sourceSha256, detectionSha256: fixed.sha256, analysis });
}

await mkdir(out, { recursive: true });
const harness = await createRenderHarness();
try {
  for (const id of ["juri-frontal", "A6"]) {
    await capture(harness, inputs.samples.find(photo => photo.id === id));
  }
  if (harness.external.length) throw new Error("로컬 밖 요청 발생");
  const rows = records => records.map(record => "    " + JSON.stringify(record)).join(",\n");
  const manifest = `{\n  "format": "imggen2.retouchGolden.skin.v1",\n  "photos": [\n${rows(photos)}\n  ],\n  "samples": [\n${rows(samples)}\n  ]\n}\n`;
  if (check && manifest !== await readFile(join(root, "tests/fixtures/retouch-golden/skin-manifest.json"), "utf8")) {
    throw new Error("피부 렌더·분석 기준이 달라졌습니다");
  }
  await writeFile(join(out, "skin-manifest.json"), manifest);
  console.log("피부 렌더", samples.length, "분석", photos.flatMap(photo => photo.analysis).length);
} finally {
  await harness.close();
}
