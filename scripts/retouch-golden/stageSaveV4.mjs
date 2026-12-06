// 하네스의 캐시에 V4 저장 사례(RGBA bin + save-cases.json)를 준비한다(stageRender.mjs와 같은 자리).
//   scripts/isolated.sh node scripts/retouch-golden/stageSaveV4.mjs <하네스 retouch-render 캐시 경로> [--save-dir DIR]
// --save-dir 기본은 output/retouch-golden/save(packSaveV4.mjs 산출물)다. 사례 목록은 그 폴더의
// cases.json에서 읽고 rgba/<id>.rgba8.bin을 기록된 rgbaSha256과 대조해 복사한다.
// 시뮬레이터에서는 RenderProbe.tsx의 save 레인이
// save-cases.json을 읽어 saveRenderProbe.drawSaveCase로 <캐시>/save-results/<id>.save.{png,jpg,json}을 남긴다.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./detectBin.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cache = process.argv[2];
if (!cache) throw new Error("하네스의 retouch-render 캐시 경로가 필요합니다");
const at = process.argv.indexOf("--save-dir");
const saveDir = at >= 0 ? resolve(process.argv[at + 1]) : resolve(root, "output/retouch-golden/save");

const manifest = JSON.parse(readFileSync(join(saveDir, "cases.json"), "utf8"));
if (manifest.format !== "imggen2.retouchGolden.save.v1") throw new Error("저장 기준 형식을 확인하세요");
mkdirSync(join(cache, "rgba"), { recursive: true });
const cases = manifest.cases.map((item) => {
  const rgba = readFileSync(join(saveDir, "rgba", `${item.id}.rgba8.bin`));
  if (sha256(rgba) !== item.rgbaSha256) {
    throw new Error(`RGBA 해시 불일치 (${item.id})`);
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(item.id)) throw new Error("잘못된 저장 사례 이름");
  for (const suffix of ["png", "jpg", "json"]) {
    rmSync(join(cache, "save-results", item.id + ".save." + suffix), { force: true });
  }
  writeFileSync(join(cache, "rgba", `${item.id}.rgba8.bin`), rgba);
  return { id: item.id, rgbaPath: `rgba/${item.id}.rgba8.bin`, rgbaSha256: item.rgbaSha256, width: item.width, height: item.height };
});
writeFileSync(join(cache, "save-cases.json"), JSON.stringify(cases, null, 2) + "\n");
console.log(`[save-stage] ${cases.length}사례 → ${join(cache, "save-cases.json")}`);
