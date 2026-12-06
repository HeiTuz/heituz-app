import assert from "node:assert/strict";
import { test } from "node:test";
import { dragEdge, settleEdge } from "./settleEdge";

test("세로 사진은 칸의 높이에 맞춘 긴 변으로 그린다", () => {
  // 칸 402x411pt, 3배 화면 = 1206x1233px에 1536x2048 사진이 앉는 높이
  assert.equal(settleEdge({ width: 1536, height: 2048 }, { width: 1206, height: 1233 }), 1233);
});

test("가로 사진은 칸의 너비에 맞춘 긴 변으로 그린다", () => {
  assert.equal(settleEdge({ width: 2048, height: 1536 }, { width: 1206, height: 1233 }), 1206);
});

test("사진보다 큰 칸이어도 사진 긴 변을 넘기지 않는다", () => {
  assert.equal(settleEdge({ width: 900, height: 1200 }, { width: 3000, height: 3000 }), 1200);
});

test("작은 칸이거나 칸 크기를 모르면 드래그 크기보다 작게 내리지 않는다", () => {
  assert.equal(settleEdge({ width: 1536, height: 2048 }, { width: 300, height: 400 }), dragEdge);
  assert.equal(settleEdge({ width: 1536, height: 2048 }, null), dragEdge);
  assert.equal(settleEdge({ width: 1536, height: 2048 }, { width: 1, height: 1 }), dragEdge);
});

test("칸 px의 부동소수 잡음이 긴 변을 한 칸 키우지 않는다", () => {
  assert.equal(settleEdge({ width: 1536, height: 2048 }, { width: 1206, height: 1021.0000305175781 }), 1021);
});
