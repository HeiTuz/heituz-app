import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { LOOK_DATA_LOADERS, LOOK_SHA256 } from "../modules/render/color/looks/generated";
import {
  clearLookTables, decodeLookTable, defaultLookSelection, isKnownLook, isLookId, LOOK_IDS, loadLookTable, lookSha256,
} from "../modules/render/color/lookCatalog";
import { LUT_SIZE, applyFilterLut, layerIndexFor, sampleLutTrilinear } from "../modules/render/color/lookLut";

const rgb8 = (rgba: Uint8Array) => {
  const out = Buffer.alloc((rgba.length / 4) * 3);
  for (let i = 0; i < rgba.length / 4; i += 1) { out[i * 3] = rgba[i * 4]; out[i * 3 + 1] = rgba[i * 4 + 1]; out[i * 3 + 2] = rgba[i * 4 + 2]; }
  return out;
};

test("카탈로그의 룩 10개는 생성된 해시·로더 목록과 같은 이름이다", () => {
  assert.equal(LOOK_IDS.length, 10);
  assert.deepEqual([...LOOK_IDS].sort(), Object.keys(LOOK_SHA256).sort());
  assert.deepEqual([...LOOK_IDS].sort(), Object.keys(LOOK_DATA_LOADERS).sort());
  assert.equal(new Set(Object.values(LOOK_SHA256)).size, 10);
});

test("룩 표는 저장소에 들어 있는 바이트가 레시피에 적는 sha256과 같고 알파는 255다", async () => {
  for (const id of LOOK_IDS) {
    const table = await loadLookTable(id);
    assert.equal(table.length, LUT_SIZE ** 3 * 4, id);
    assert.equal(createHash("sha256").update(rgb8(table)).digest("hex"), lookSha256(id), id);
    for (let i = 3; i < table.length; i += 4 * 997) assert.equal(table[i], 255);
  }
});

test("룩 표는 앱 로더 좌표(레이어 B, 행 G, 열 R)로 읽히고 검정과 흰색이 룩의 의도에 맞는다", async () => {
  const mono = await loadLookTable("mono");
  const at = (r: number, g: number, b: number) => [0, 1, 2].map((k) => mono[layerIndexFor(LUT_SIZE, r, g, b) + k]);
  const [r, g, b] = at(40, 40, 40);
  assert.ok(Math.abs(r - g) < 12 && Math.abs(g - b) < 12, "모노는 회색 축 근처 값을 낸다");
  const [rr, , bb] = at(63, 63, 63);
  assert.ok(rr >= 240 && bb >= 235, "흰색은 거의 흰색");
  const clear = await loadLookTable("clear");
  assert.deepEqual(sampleLutTrilinear(clear, 0.5, 0.5, 0.5).map((v) => v > 0.5), [true, true, true], "맑음은 중간톤을 밝힌다");
});

test("룩 표는 최근 쓴 3개를 같은 배열로 돌려주고 가장 오래 안 쓴 것부터 놓는다(바이트는 항상 같다)", async () => {
  const clear = await loadLookTable("clear");
  const peach = await loadLookTable("peach");
  const cream = await loadLookTable("cream");
  assert.equal(await loadLookTable("clear"), clear, "쥐고 있으면 같은 배열");
  await loadLookTable("dew"); // 순서 peach, cream, clear, dew에서 peach가 밀려난다
  assert.equal(await loadLookTable("cream"), cream);
  const reloaded = await loadLookTable("peach");
  assert.notEqual(reloaded, peach, "밀려난 표는 다시 푼다");
  assert.deepEqual(reloaded, peach);
});

test("clearLookTables 뒤에는 쥐던 표를 다시 푼다", async () => {
  const clear = await loadLookTable("clear");
  clearLookTables();
  const again = await loadLookTable("clear");
  assert.notEqual(again, clear);
  assert.deepEqual(again, clear);
});

test("깨졌거나 잘린 표는 조용히 그리지 않고 던진다", () => {
  assert.throws(() => decodeLookTable("AAAA"), /길이/);
  assert.throws(() => decodeLookTable("*".repeat(1048576)), /base64/);
  assert.throws(() => decodeLookTable("é".repeat(1048576)), /base64/);
});

test("룩 이름·기본 강도·레시피 일치 판정", () => {
  assert.deepEqual(defaultLookSelection("golden"), { id: "golden", strength: 60 });
  assert.deepEqual(defaultLookSelection("peach"), { id: "peach", strength: 60 });
  assert.deepEqual(LOOK_IDS.filter((id) => defaultLookSelection(id).strength === 60), ["peach", "golden"]);
  assert.equal(isLookId("film"), true);
  assert.equal(isLookId("FT000000001"), false);
  assert.equal(isKnownLook({ id: "film", sha256: lookSha256("film") }), true);
  assert.equal(isKnownLook({ id: "film", sha256: "b".repeat(64) }), false);
  assert.equal(isKnownLook({ id: "nope", sha256: lookSha256("film") }), false);
});

test("룩 강도는 원색에서 표 값까지 직선으로 섞인다(0은 그대로, 100은 표 그대로)", async () => {
  const film = await loadLookTable("film");
  const color: [number, number, number] = [0.8, 0.5, 0.3];
  const full = applyFilterLut(film, color, 1);
  assert.deepEqual(full, sampleLutTrilinear(film, ...color));
  assert.deepEqual(applyFilterLut(film, color, 0), color);
  const half = applyFilterLut(film, color, 0.5);
  for (let k = 0; k < 3; k += 1) assert.ok(Math.abs(half[k] - (color[k] + full[k]) / 2) < 1e-12);
  assert.notDeepEqual(full, color);
});
