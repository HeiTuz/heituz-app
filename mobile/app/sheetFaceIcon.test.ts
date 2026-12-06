import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeSheetThumbLayout,
  extractSheetFacesFromPacket,
  isThreeTwoSheet,
  selectSheetFrontFace,
  type SheetFaceBox,
} from "./sheetFaceIcon.ts";

function buildPacket(width: number, height: number, faces: Array<{ minX: number; maxX: number; minY: number; maxY: number; noseX: number }>): ArrayBuffer {
  const buf = new ArrayBuffer(48 + faces.length * 478 * 16);
  const view = new DataView(buf);
  view.setUint32(0, 0x48545244);
  view.setUint32(4, 1, true);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  view.setUint32(28, faces.length, true);
  faces.forEach((f, faceIdx) => {
    const base = 48 + faceIdx * 478 * 16;
    for (let i = 0; i < 478; i++) {
      const x = i === 1 ? f.noseX : i % 2 === 0 ? f.minX : f.maxX;
      const y = i % 2 === 0 ? f.minY : f.maxY;
      view.setFloat64(base + i * 16, x, true);
      view.setFloat64(base + i * 16 + 8, y, true);
    }
  });
  return buf;
}

test("16:9 얼굴 시트는 검출 없이도 중앙 정면 패널(1/3~2/3)로 크롭한다", () => {
  const layout = computeSheetThumbLayout({
    size: 64,
    imageWidth: 1600,
    imageHeight: 900,
    isBodySheet: false,
  });
  assert.equal(Math.round(layout.width), 192);
  assert.equal(Math.round(layout.height), 108);
  assert.equal(Math.round(layout.left), -64);
  assert.ok(layout.top <= 0 && layout.top + layout.height >= 64);
});

test("16:9 체형 시트는 검출 없이도 우측 정면 초상 패널(0.40~1.00)로 크롭한다", () => {
  const layout = computeSheetThumbLayout({
    size: 64,
    imageWidth: 1600,
    imageHeight: 900,
    isBodySheet: true,
  });
  const panelLeftInRendered = 0.4 * layout.width;
  assert.ok(layout.left <= -panelLeftInRendered + 0.01);
  assert.ok(layout.left + layout.width >= 64 - 0.01);
  assert.ok(layout.top <= 0 && layout.top + layout.height >= 64);
});

test("3:4 일반 단일 사진은 시트 패널 줌을 하지 않고 cover로 정면 상단을 맞춘다", () => {
  const layout = computeSheetThumbLayout({
    size: 64,
    imageWidth: 900,
    imageHeight: 1200,
    isBodySheet: false,
  });
  assert.equal(Math.round(layout.width), 64);
  assert.equal(Math.round(layout.height), 85);
  assert.equal(layout.left, 0);
  assert.ok(layout.top <= 0 && layout.top + layout.height >= 64);
});

test("검출된 얼굴이 패널 안에서 약간 치우쳐도 옆 패널로 새지 않게 경계 안에서 맞춘다", () => {
  const layout = computeSheetThumbLayout({
    size: 64,
    imageWidth: 1600,
    imageHeight: 900,
    isBodySheet: true,
    detectedFace: { cx: 0.91, cy: 0.44, fw: 0.14, fh: 0.34, noseX: 0.91 },
  });
  const visibleLeftNorm = (-layout.left) / layout.width;
  const visibleRightNorm = (-layout.left + 64) / layout.width;
  assert.ok(visibleLeftNorm >= 0.4 - 1e-6);
  assert.ok(visibleRightNorm <= 1 + 1e-6);
  assert.ok(layout.top <= 0 && layout.top + layout.height >= 64);
});

test("HTRD 패킷에서 얼굴 시트는 중앙 얼굴, 체형 시트는 우측 대형 얼굴을 고른다", () => {
  const faceSheetPacket = buildPacket(1600, 900, [
    { minX: 0.08, maxX: 0.25, minY: 0.18, maxY: 0.68, noseX: 0.14 },
    { minX: 0.41, maxX: 0.59, minY: 0.18, maxY: 0.68, noseX: 0.50 },
    { minX: 0.75, maxX: 0.92, minY: 0.18, maxY: 0.68, noseX: 0.86 },
  ]);
  const parsedFaceSheet = extractSheetFacesFromPacket(faceSheetPacket);
  assert.ok(parsedFaceSheet);
  const pickedFace = selectSheetFrontFace(parsedFaceSheet.faces, { isBodySheet: false, isSheet: true });
  assert.ok(pickedFace && Math.abs(pickedFace.cx - 0.5) < 0.02);

  const bodySheetPacket = buildPacket(1600, 900, [
    { minX: 0.09, maxX: 0.13, minY: 0.10, maxY: 0.22, noseX: 0.11 },
    { minX: 0.74, maxX: 0.92, minY: 0.16, maxY: 0.58, noseX: 0.83 },
  ]);
  const parsedBodySheet = extractSheetFacesFromPacket(bodySheetPacket);
  assert.ok(parsedBodySheet);
  const pickedBody: SheetFaceBox | null = selectSheetFrontFace(parsedBodySheet.faces, { isBodySheet: true, isSheet: true });
  assert.ok(pickedBody && pickedBody.cx > 0.75);
});

test("얼굴 시트 중앙 얼굴이 없으면 양옆 3/4 패널 얼굴을 선택하지 않고, 체형 시트는 우측 패널(0.64~1.0)을 우선한다", () => {
  const onlySideFaces: SheetFaceBox[] = [
    { cx: 0.27, cy: 0.45, fw: 0.14, fh: 0.40, noseX: 0.28 },
    { cx: 0.73, cy: 0.45, fw: 0.14, fh: 0.40, noseX: 0.72 },
    { cx: 0.50, cy: 0.45, fw: 0, fh: 0.30, noseX: 0.50 },
  ];
  assert.equal(selectSheetFrontFace(onlySideFaces, { isBodySheet: false, isSheet: true }), null);

  const bodyWithMiddleArtifact: SheetFaceBox[] = [
    { cx: 0.61, cy: 0.22, fw: 0.08, fh: 0.18, noseX: 0.61 },
    { cx: 0.83, cy: 0.38, fw: 0.14, fh: 0.36, noseX: 0.83 },
  ];
  const pickedBody = selectSheetFrontFace(bodyWithMiddleArtifact, { isBodySheet: true, isSheet: true });
  assert.ok(pickedBody && Math.abs(pickedBody.cx - 0.83) < 1e-6);

  const bodyBoundaryOnly: SheetFaceBox[] = [
    { cx: 0.61, cy: 0.35, fw: 0.12, fh: 0.30, noseX: 0.61 },
  ];
  const boundaryFallback = selectSheetFrontFace(bodyBoundaryOnly, { isBodySheet: true, isSheet: true });
  assert.ok(boundaryFallback && Math.abs(boundaryFallback.cx - 0.61) < 1e-6);
});

test("3:2 얼굴·체형 시트는 검출 없이도 좌측 절반(0~0.50) 정면 앵커로 크롭한다", () => {
  assert.equal(isThreeTwoSheet(1872, 1248), true);
  assert.equal(isThreeTwoSheet(1600, 900), false);
  assert.equal(isThreeTwoSheet(900, 1200), false);
  for (const isBodySheet of [false, true]) {
    const layout = computeSheetThumbLayout({
      size: 64,
      imageWidth: 1872,
      imageHeight: 1248,
      isBodySheet,
    });
    const visibleLeftNorm = (-layout.left) / layout.width;
    const visibleRightNorm = (-layout.left + 64) / layout.width;
    assert.equal(Math.round(layout.width), 128);
    assert.ok(visibleLeftNorm >= -1e-6);
    assert.ok(visibleRightNorm <= 0.50 + 1e-6);
    assert.ok(layout.top <= 0 && layout.top + layout.height >= 64);
  }
});

test("HTRD 패킷에서 3:2 얼굴·체형 시트는 우측 보조 얼굴 대신 좌측 절반(cx<=0.50) 대형 정면 얼굴을 고른다", () => {
  const packet = buildPacket(1872, 1248, [
    { minX: 0.11, maxX: 0.39, minY: 0.14, maxY: 0.72, noseX: 0.25 },
    { minX: 0.56, maxX: 0.70, minY: 0.12, maxY: 0.42, noseX: 0.63 },
    { minX: 0.78, maxX: 0.92, minY: 0.12, maxY: 0.42, noseX: 0.85 },
    { minX: 0.56, maxX: 0.70, minY: 0.56, maxY: 0.86, noseX: 0.63 },
  ]);
  const parsed = extractSheetFacesFromPacket(packet);
  assert.ok(parsed);
  for (const isBodySheet of [false, true]) {
    const picked = selectSheetFrontFace(parsed.faces, {
      isBodySheet,
      isSheet: true,
      isLeftAnchorSheet: isThreeTwoSheet(parsed.width, parsed.height),
    });
    assert.ok(picked && Math.abs(picked.cx - 0.25) < 0.02);
  }
});
