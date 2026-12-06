import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWarpMeshBands } from "./mesh";
import {
  buildPreviewMesh,
  PREVIEW_MESH_MAX_HEIGHT,
  PREVIEW_MESH_MAX_WIDTH,
  previewMapShapeValid,
} from "./previewMesh";
import { sourceUvAt, type WarpMap } from "./sourceUv";

function field(displace: (u: number, v: number) => [number, number], width = 256, height = 512): WarpMap {
  const data = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width, v = (y + 0.5) / height;
    const [du, dv] = displace(u, v);
    const i = (y * width + x) * 2;
    data[i] = u + du; data[i + 1] = v + dv;
  }
  return { width, height, heightScale: 1.15, data };
}

// 기준은 각 축소 칸 중심에서 기존 sourceUvAt을 적용한 f32 맵과 기존 메시다.
function reference(map: WarpMap): WarpMap {
  const width = Math.min(map.width, PREVIEW_MESH_MAX_WIDTH);
  const height = Math.min(map.height, PREVIEW_MESH_MAX_HEIGHT);
  const data = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [u, v] = sourceUvAt(map, (x + 0.5) / width, (y + 0.5) / height);
    const i = (y * width + x) * 2;
    data[i] = u; data[i + 1] = v;
  }
  return { ...map, width, height, data };
}

const size = { outputWidth: 320, outputHeight: 480, sourceWidth: 1216, sourceHeight: 1824 };
function compare(map: WarpMap) {
  const expected = buildWarpMeshBands({ ...size, map: reference(map) }).bands[0];
  const actual = buildPreviewMesh({ ...size, map });
  assert.deepEqual(actual.positions, expected.positions);
  assert.deepEqual(actual.indices, expected.indices);
  assert.equal(actual.textures.length, expected.textures.length);
  for (let i = 0; i < actual.textures.length; i++) {
    assert.ok(Math.abs(actual.textures[i].x - expected.textures[i].x) < 1e-8);
    assert.ok(Math.abs(actual.textures[i].y - expected.textures[i].y) < 1e-8);
  }
}

test("항등, 길이 및 국소 변위가 기준 메시와 같다", () => {
  compare(field(() => [0, 0]));
  compare(field((_u, v) => [0, 0.08 * (v - 0.5)]));
  compare(field((u, v) => [0.04 * Math.max(0, 1 - Math.hypot(u - 0.5, v - 0.5) / 0.2), 0]));
});

test("크기가 다른 맵과 출력 크기를 번갈아 써도 좌표가 유지된다", () => {
  for (const [w, h] of [[1, 1], [13, 17], [63, 129], [257, 513], [256, 512]]) {
    compare(field((u, v) => [0.01 * v, -0.01 * u], w, h));
  }
  const map = field(() => [0, 0]);
  const a = buildPreviewMesh({ ...size, map });
  assert.equal(a.positions.length, (PREVIEW_MESH_MAX_WIDTH + 2) * (PREVIEW_MESH_MAX_HEIGHT + 2));
  const firstTexPoint = a.textures[0];
  const b = buildPreviewMesh({ ...size, outputWidth: 100, map });
  assert.notDeepEqual(a.positions, b.positions);
  assert.deepEqual(a.textures, b.textures);
  assert.equal(b.textures[0], firstTexPoint);
});

test("잘못된 구조와 표본 좌표를 거부한다", () => {
  const map = field(() => [0, 0]);
  assert.equal(previewMapShapeValid({ ...map, data: new Float32Array(1) }), false);
  map.data.fill(NaN);
  assert.throws(() => buildPreviewMesh({ ...size, map }));
});
