export type SheetFaceBox = {
  cx: number;
  cy: number;
  fw: number;
  fh: number;
  noseX?: number;
};

export type DetectedSheetFaces = {
  width: number;
  height: number;
  faces: SheetFaceBox[];
};

export type SheetThumbInput = {
  size: number;
  imageWidth: number;
  imageHeight: number;
  isBodySheet: boolean;
  detectedFace?: SheetFaceBox | null;
};

export type SheetThumbLayout = {
  width: number;
  height: number;
  left: number;
  top: number;
};

const HTRD_MAGIC = 0x48545244;
const HEADER_BYTES = 48;
const FACE_POINTS = 478;
const SHEET_MIN_ASPECT = 1.4;
const LEGACY_WIDE_SHEET_MIN_ASPECT = 1.65;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function isHorizontalSheet(imageWidth: number, imageHeight: number): boolean {
  return imageWidth > 0 && imageHeight > 0 && imageWidth / imageHeight >= SHEET_MIN_ASPECT;
}

export function isThreeTwoSheet(imageWidth: number, imageHeight: number): boolean {
  if (imageWidth <= 0 || imageHeight <= 0) return false;
  const aspect = imageWidth / imageHeight;
  return aspect >= SHEET_MIN_ASPECT && aspect < LEGACY_WIDE_SHEET_MIN_ASPECT;
}

function readFaceBox(data: DataView, faceOffset: number): SheetFaceBox | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < FACE_POINTS; i++) {
    const x = data.getFloat64(faceOffset + i * 16, true);
    const y = data.getFloat64(faceOffset + i * 16 + 8, true);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const noseX = data.getFloat64(faceOffset + 16, true);
  return {
    cx: clamp((minX + maxX) / 2, 0, 1),
    cy: clamp((minY + maxY) / 2, 0, 1),
    fw: Math.max(0, maxX - minX),
    fh: Math.max(0, maxY - minY),
    noseX: Number.isFinite(noseX) ? noseX : undefined,
  };
}

/** VisionDetector HTRD v1 패킷에서 각 얼굴의 정규화 바운딩 박스를 꺼낸다. */
export function extractSheetFacesFromPacket(packet: ArrayBuffer): DetectedSheetFaces | null {
  const data = new DataView(packet);
  if (data.byteLength < HEADER_BYTES) return null;
  if (data.getUint32(0) !== HTRD_MAGIC || data.getUint32(4, true) !== 1) return null;
  const width = data.getUint32(8, true);
  const height = data.getUint32(12, true);
  const faceCount = data.getUint32(28, true);
  const needed = HEADER_BYTES + faceCount * FACE_POINTS * 16;
  if (width === 0 || height === 0 || data.byteLength < needed) return null;
  const faces: SheetFaceBox[] = [];
  for (let idx = 0; idx < faceCount; idx++) {
    const box = readFaceBox(data, HEADER_BYTES + idx * FACE_POINTS * 16);
    if (box) faces.push(box);
  }
  return { width, height, faces };
}

/** 시트/단일 사진 종류에 맞는 정면 얼굴 박스를 고른다. */
export function selectSheetFrontFace(
  faces: readonly SheetFaceBox[],
  options: { isBodySheet: boolean; isSheet: boolean; isLeftAnchorSheet?: boolean },
): SheetFaceBox | null {
  const valid = faces.filter((f) => f.fw > 0 && f.fh > 0);
  if (valid.length === 0) return null;
  const largest = (list: readonly SheetFaceBox[]) =>
    list.reduce<SheetFaceBox | null>((best, f) => (!best || f.fw * f.fh > best.fw * best.fh ? f : best), null);
  if (options.isLeftAnchorSheet) {
    return largest(valid.filter((f) => f.cx <= 0.50));
  }
  if (!options.isSheet) return largest(valid);
  if (options.isBodySheet) {
    const rightPanel = valid.filter((f) => f.cx >= 0.64);
    return largest(rightPanel.length > 0 ? rightPanel : valid.filter((f) => f.cx >= 0.58));
  }
  const middle = valid.filter((f) => f.cx >= 0.34 && f.cx <= 0.66);
  if (middle.length === 0) return null;
  return middle.reduce((best, f) =>
    Math.abs(f.cx - 0.5) < Math.abs(best.cx - 0.5) ? f : best,
  );
}

function sheetPanelBounds(imageWidth: number, imageHeight: number, isBodySheet: boolean): { left: number; right: number } {
  if (isThreeTwoSheet(imageWidth, imageHeight)) return { left: 0, right: 0.50 };
  // 16:9 체형 시트 v2는 왼쪽 40%가 목 아래 몸, 오른쪽 60%가 얼굴·어깨 초상이다.
  return isBodySheet ? { left: 0.4, right: 1 } : { left: 1 / 3, right: 2 / 3 };
}

/** 3:2·16:9 얼굴·체형 시트 또는 일반 사진에서 정면 얼굴 중심의 정사각형 크롭 배치를 계산한다. */
export function computeSheetThumbLayout(input: SheetThumbInput): SheetThumbLayout {
  const { size, imageWidth, imageHeight, isBodySheet, detectedFace } = input;
  if (size <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { width: Math.max(0, size), height: Math.max(0, size), left: 0, top: 0 };
  }
  if (!isHorizontalSheet(imageWidth, imageHeight)) {
    const scale = Math.max(size / imageWidth, size / imageHeight);
    const width = imageWidth * scale;
    const height = imageHeight * scale;
    const targetX = detectedFace ? detectedFace.cx : 0.5;
    const targetY = detectedFace ? detectedFace.cy - detectedFace.fh * 0.06 : 0.4;
    return {
      width,
      height,
      left: clamp(-(targetX * width - size / 2), size - width, 0),
      top: clamp(-(targetY * height - size / 2), size - height, 0),
    };
  }
  const panel = sheetPanelBounds(imageWidth, imageHeight, isBodySheet);
  const panelPx = (panel.right - panel.left) * imageWidth;
  const maxCrop = Math.min(panelPx, imageHeight);
  const desiredCrop = detectedFace
    ? Math.max(detectedFace.fw * imageWidth * 1.85, detectedFace.fh * imageHeight * 1.55)
    : maxCrop;
  const cropSide = clamp(desiredCrop, Math.min(maxCrop, maxCrop * 0.58), maxCrop);
  const scale = size / cropSide;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const targetX = detectedFace ? detectedFace.cx : (panel.left + panel.right) / 2;
  const targetY = detectedFace ? detectedFace.cy - detectedFace.fh * 0.08 : 0.42;
  return {
    width,
    height,
    left: clamp(-(targetX * width - size / 2), size - panel.right * width, -(panel.left * width)),
    top: clamp(-(targetY * height - size / 2), size - height, 0),
  };
}
