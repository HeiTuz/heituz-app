// 하네스의 캐시에 수동 색감·룩과 변형 비교용 입력을 준비한다.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { V1_CASES } from "./renderCasesV1.mjs";
import { parseRenderManifest } from "./renderNumbers.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cache = process.argv[2];
if (!cache) throw new Error("하네스의 retouch-render 캐시 경로가 필요합니다");
const manifestPath = process.argv[3] ?? join(root, "tests/fixtures/retouch-golden/render-manifest.json");
const renderDir = process.argv[4] ?? join(root, "output/retouch-golden/render");
// 격리 실행에서는 사진을 내보낸 홈 경로를 마지막 인자로 지정한다.
const photoHome = process.argv[5] ?? homedir();
const manifest = parseRenderManifest(await readFile(manifestPath, "utf8"));
if (manifest.format !== "imggen2.retouchGolden.render.v1") throw new Error("렌더 기준 형식을 확인하세요");
await mkdir(cache, { recursive: true });

async function stage(path, name, hash) {
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`입력 해시 불일치 (${name})`);
  await writeFile(join(cache, name), bytes);
}

const warpCases = [];
const colorCases = [];
const autoCases = [];
const stagedPhotos = new Set();
for (const sample of manifest.samples) {
  if (!["v1", "v2"].includes(sample.lane)) continue;
  const photo = manifest.photos.find(entry => entry.id === sample.photo);
  if (!photo) throw new Error(`사진 정보 누락 (${sample.id})`);
  const imagePath = photo.sourceSha256 + extname(photo.source);
  if (!stagedPhotos.has(imagePath)) {
    const sourcePath = photo.source.startsWith("~/")
      ? join(photoHome, photo.source.slice(2))
      : resolve(root, photo.source);
    await stage(sourcePath, imagePath, photo.sourceSha256);
    stagedPhotos.add(imagePath);
  }
  if (sample.lane === "v1") {
    const item = { id: sample.id, imagePath, color: sample.recipe.color };
    const filter = sample.recipe.filter;
    if (filter?.lut) {
      const path = basename(filter.lut.path);
      await stage(join(renderDir, filter.lut.path), path, filter.lut.sha256);
      item.filter = { path, sha256: filter.lut.sha256, strength: filter.strength };
    }
    if (sample.auto?.baseline) {
      const definition = V1_CASES.find(one => one.id === sample.id);
      if (!definition?.auto) throw new Error(`자동 색감 사례 설정 누락 (${sample.id})`);
      autoCases.push({ id: sample.id, photo: sample.photo, imagePath, auto: definition.auto,
        colorPatch: definition.color, lookStrength: item.filter?.strength,
        lutPath: item.filter?.path, lutSha256: item.filter?.sha256 });
    } else {
      colorCases.push(item);
    }
    continue;
  }
  const map = sample.warp;
  if (!map?.rust?.path || map.rust.sha256 !== map.sha256 || map.rust.heightScale !== map.heightScale) {
    throw new Error(`두 엔진의 맵을 확인하세요 (${sample.id})`);
  }
  const mapPath = basename(map.rust.path);
  await stage(join(renderDir, map.rust.path), mapPath, map.rust.sha256);
  const bits = Buffer.alloc(4);
  bits.writeUInt32BE(Number(map.heightScale));
  warpCases.push({ id: sample.id, imagePath, mapPath, mapSha256: map.rust.sha256, heightScale: bits.readFloatBE() });
}
for (const [lane, cases] of [["warp", warpCases], ["color", colorCases], ["auto", autoCases]]) {
  if (!cases.length) throw new Error(`준비된 사례가 없습니다 (${lane})`);
  await writeFile(join(cache, `${lane}-cases.json`), JSON.stringify(cases));
  console.log(lane, cases.length);
}
