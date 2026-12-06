import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import { measureFace } from "../../ui/src/lib/capture/geometryMeasurements.ts";
import type { FrontMeasure } from "./captureGuide.ts";

interface Vision extends HybridObject<{ ios: "c++"; android: "c++" }> {
  detectImage(path: string): Promise<ArrayBuffer>;
}

const FACE_POINTS = 478;
const HEADER_BYTES = 48;

const fsPath = (uri: string) => uri.startsWith("file://") ? decodeURIComponent(uri.slice(7)) : uri;

/** 선택 사진 한 장의 검출 패킷만 읽고 바로 수치로 바꾼다. 원본 바이트는 보관하지 않는다. */
/** 화면은 이 문구를 받으면 현재 언어 문구로 바꿔 보여 준다. */
export const faceInfoUnreadable = "얼굴을 찾은 정보를 읽지 못했어요.";

export async function measureFrontPhoto(path: string): Promise<FrontMeasure> {
  const packet = await NitroModules.createHybridObject<Vision>("VisionDetector").detectImage(fsPath(path));
  return measureFromPacket(packet);
}

function measureFromPacket(packet: ArrayBuffer): FrontMeasure {
  const data = new DataView(packet);
  if (data.byteLength < HEADER_BYTES || data.getUint32(0) !== 0x48545244 || data.getUint32(4, true) !== 1) {
    throw new Error(faceInfoUnreadable);
  }
  const width = data.getUint32(8, true);
  const height = data.getUint32(12, true);
  const faces = data.getUint32(28, true);
  const faceBytes = faces * FACE_POINTS * 16;
  if (width === 0 || height === 0 || data.byteLength < HEADER_BYTES + faceBytes) {
    throw new Error(faceInfoUnreadable);
  }
  if (faces === 0) return { faces: 0, widthRatio: 0, noseOffset: 0 };
  const points = Array.from({ length: FACE_POINTS }, (_, index) => ({
    x: data.getFloat64(HEADER_BYTES + index * 16, true),
    y: data.getFloat64(HEADER_BYTES + index * 16 + 8, true),
    z: 0,
  }));
  const measured = measureFace(points, { width, height, mirrored: false, faces: [points] });
  if (!measured) throw new Error(faceInfoUnreadable);
  return { faces, widthRatio: measured.widthRatio, noseOffset: measured.noseOffset };
}
