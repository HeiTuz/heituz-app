// 하네스의 캐시에 레시피 사다리 입력을 준비한다(stageRender.mjs 관례: 경로는 인자로 받아 격리 실행 안에서 돈다).
//   node scripts/retouch-golden/stageRecipe.mjs <캐시 retouch-render 경로> [매니페스트] [검출 폴더] [사진 홈] [--no-launch]
// 캐시 경로는 `xcrun simctl get_app_container <UDID> com.heituz.engineharness data`의 Library/Caches/retouch-render다
// (그 명령과 launch만 격리 밖에서 한다). 매니페스트 기본은 output/retouch-golden/recipe/recipe-manifest.json(packRecipe.mjs).
// 검출 폴더 기본은 output/retouch-golden/detect, 사진 홈 기본은 homedir()다("~/" 사진 경로의 홈).
// 쓰는 것: <사진 sha256>.<확장자>, <패킷 sha256>.detect.bin, <사례>.recipe.json, recipe-cases.json, run-on-launch.json("recipe").
// 사례는 사진마다 단계 x 변형(app 먼저, 그다음 warpThenSkin)이다. 모든 입력은 매니페스트의 sha256과 대조한다.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseRenderManifest } from "./renderNumbers.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const args = process.argv.slice(2).filter((entry) => !entry.startsWith("--"));
const cache = args[0];
if (!cache) throw new Error("하네스의 retouch-render 캐시 경로가 필요합니다");
const manifestPath = args[1] ?? join(root, "output/retouch-golden/recipe/recipe-manifest.json");
const detectDir = args[2] ?? join(root, "output/retouch-golden/detect");
const photoHome = args[3] ?? homedir();
const VARIANTS = ["app", "warpThenSkin"];
const manifest = parseRenderManifest(await readFile(manifestPath, "utf8"));
if (manifest.format !== "imggen2.retouchGolden.recipe.v1") throw new Error("레시피 기준 형식을 확인하세요");
await mkdir(cache, { recursive: true });

async function stage(path, name, hash) {
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`입력 해시 불일치 (${name})`);
  await writeFile(join(cache, name), bytes);
}

const names = new Map();
for (const photo of manifest.photos) {
  const imagePath = photo.sourceSha256 + extname(photo.source);
  const sourcePath = photo.source.startsWith("~/") ? join(photoHome, photo.source.slice(2)) : resolve(root, photo.source);
  await stage(sourcePath, imagePath, photo.sourceSha256);
  const detectionPath = photo.detect ? `${photo.detect.sha256}.detect.bin` : null;
  if (photo.detect) await stage(join(detectDir, `${photo.detect.id}.detect.bin`), detectionPath, photo.detect.sha256);
  names.set(photo.id, { imagePath, detectionPath });
}
const cases = [];
for (const variant of VARIANTS) {
  for (const sample of manifest.samples) {
    const recipePath = `${sample.id}.recipe.json`;
    await writeFile(join(cache, recipePath), JSON.stringify(sample.recipe));
    cases.push({ id: sample.id, ...names.get(sample.photo), recipePath, variant });
  }
}
await writeFile(join(cache, "recipe-cases.json"), JSON.stringify(cases));
console.log("recipe", cases.length);
if (!process.argv.includes("--no-launch")) await writeFile(join(cache, "run-on-launch.json"), JSON.stringify("recipe"));
