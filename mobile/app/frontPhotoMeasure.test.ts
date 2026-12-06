import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

let packet: ArrayBuffer = new ArrayBuffer(0);
const nitro = "data:text/javascript," + encodeURIComponent(
  "export const NitroModules = { createHybridObject() { return { async detectImage() { return globalThis.__frontPacket; } }; } };",
);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react-native-nitro-modules") return { url: nitro, shortCircuit: true };
    return next(specifier, context);
  },
});
Object.defineProperty(globalThis, "__frontPacket", { configurable: true, get: () => packet });
const { measureFrontPhoto } = await import("./frontPhotoMeasure.ts");

const FACE_POINTS = 478;

function header(faces: number, width = 1000, height = 1000): ArrayBuffer {
  const bytes = new ArrayBuffer(48 + faces * FACE_POINTS * 16);
  const view = new DataView(bytes);
  view.setUint32(0, 0x48545244);
  view.setUint32(4, 1, true);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  view.setUint32(28, faces, true);
  return bytes;
}

function put(view: DataView, index: number, x: number, y: number) {
  view.setFloat64(48 + index * 16, x, true);
  view.setFloat64(48 + index * 16 + 8, y, true);
}

function frontalPacket(): ArrayBuffer {
  const bytes = header(1);
  const view = new DataView(bytes);
  for (let index = 0; index < FACE_POINTS; index += 1) put(view, index, 0.5, 0.5);
  put(view, 234, 0.3, 0.5);
  put(view, 454, 0.7, 0.5);
  put(view, 1, 0.5, 0.55);
  put(view, 33, 0.4, 0.4);
  put(view, 133, 0.46, 0.4);
  put(view, 160, 0.42, 0.38);
  put(view, 158, 0.44, 0.38);
  put(view, 153, 0.44, 0.42);
  put(view, 144, 0.42, 0.42);
  put(view, 362, 0.54, 0.4);
  put(view, 263, 0.6, 0.4);
  put(view, 385, 0.56, 0.38);
  put(view, 387, 0.58, 0.38);
  put(view, 373, 0.58, 0.42);
  put(view, 380, 0.56, 0.42);
  return bytes;
}

test("정면 패킷의 얼굴 수, 폭 비율, 코 편차를 헤더 크기로 잰다", async () => {
  packet = frontalPacket();
  const measured = await measureFrontPhoto("file:///tmp/front%20photo.jpg");
  assert.equal(measured.faces, 1);
  assert.ok(Math.abs(measured.widthRatio - 0.4) < 1e-9);
  assert.ok(Math.abs(measured.noseOffset) < 1e-9);
});

test("얼굴이 없으면 0이고 깨진 패킷은 수치를 만들지 않는다", async () => {
  packet = header(0);
  assert.deepEqual(await measureFrontPhoto("/tmp/empty.jpg"), { faces: 0, widthRatio: 0, noseOffset: 0 });
  packet = header(1).slice(0, 48);
  await assert.rejects(measureFrontPhoto("/tmp/short.jpg"), /얼굴을 찾은 정보를 읽지 못했어요/);
  packet = header(1, 0, 1000);
  await assert.rejects(measureFrontPhoto("/tmp/nowidth.jpg"), /얼굴을 찾은 정보를 읽지 못했어요/);
});
