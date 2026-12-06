// Q38 사진 16장과 색표를 하네스의 자동 색감 입력으로 준비한다.
// scripts/isolated.sh node scripts/retouch-golden/stageFourSlider.mjs <retouch-render> <사진을 내보낸 홈>
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./detectBin.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [cache, photoHome] = process.argv.slice(2);
if (!cache || !photoHome) throw new Error("하네스 캐시와 원본 사진의 홈 경로가 필요합니다");
const manifest = (name) => JSON.parse(readFileSync(join(root, "tests/fixtures/retouch-golden", name), "utf8"));
const portraits = manifest("detect-manifest.json").samples.filter((item) => item.id !== "juri-fullbody-seated-orient6");
const chart = manifest("render-manifest.json").photos.find((item) => item.id === "chart24");
if (!chart || portraits.length !== 16) throw new Error("비교판 사진과 색표 목록을 확인하세요");
mkdirSync(cache, { recursive: true });
const cases = [...portraits, chart].map(({ id: photo, source, sourceSha256 }) => {
  const path = source.startsWith("~/") ? join(photoHome, source.slice(2)) : resolve(root, source);
  const bytes = readFileSync(path);
  if (sha256(bytes) !== sourceSha256) throw new Error(`사진 해시 불일치 (${photo})`);
  const imagePath = sourceSha256 + extname(path);
  const id = `ed2-${photo}-fourSlider`;
  for (const suffix of [".auto.json", ".render.png"]) rmSync(join(cache, "auto-results", id + suffix), { force: true });
  writeFileSync(join(cache, imagePath), bytes);
  return { id, photo, imagePath, auto: "fourSlider" };
});
writeFileSync(join(cache, "auto-cases.json"), JSON.stringify(cases));
console.log(`네 조절값 입력 ${cases.length}장`);
