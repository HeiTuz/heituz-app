// S1에는 같은 검출과 축소 화소를, V3에는 원본 사진과 레시피를 준다.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./detectBin.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [cache, photoHome] = process.argv.slice(2);
if (!cache || !photoHome) throw new Error("하네스의 캐시와 사진 홈 경로가 필요합니다");
const manifest = JSON.parse(await readFile(join(root, "tests/fixtures/retouch-golden/skin-manifest.json"), "utf8"));
const staged = new Set();
const analysisCases = [], renderCases = [];
await mkdir(cache, { recursive: true });

async function stage(path, hash, suffix) {
  const bytes = await readFile(path);
  if (sha256(bytes) !== hash) throw new Error("피부 입력 해시 불일치 " + path);
  const name = hash + suffix;
  if (!staged.has(name)) {
    await writeFile(join(cache, name), bytes);
    staged.add(name);
  }
  return name;
}

for (const photo of manifest.photos) {
  const source = photo.source.startsWith("~/") ? join(photoHome, photo.source.slice(2)) : resolve(root, photo.source);
  const imagePath = await stage(source, photo.sourceSha256, extname(source));
  const detectionPath = await stage(join(root, "output/retouch-golden/detect", photo.id + ".detect.bin"), photo.detectionSha256, ".detect.bin");
  for (const entry of photo.analysis) {
    const id = [photo.id, entry.selected, entry.scope].join("-");
    const rawPath = await stage(join(root, "output/retouch-golden/skin-fixed/analysis", id, "raw.rgba"), entry.hashes.raw, ".rgba");
    analysisCases.push({ id, imagePath, detectionPath, rawPath, width: entry.width, height: entry.height,
      selected: entry.selected, scope: entry.scope });
  }
  for (const sample of manifest.samples.filter(sample => sample.photo === photo.id)) {
    const { id, selected, scope, adjustment } = sample;
    renderCases.push({ id, imagePath, detectionPath, selected, scope, adjustment });
  }
}
await writeFile(join(cache, "analysis-cases.json"), JSON.stringify(analysisCases));
await writeFile(join(cache, "skin-cases.json"), JSON.stringify(renderCases));
console.log("피부 분석", analysisCases.length, "렌더", renderCases.length);
