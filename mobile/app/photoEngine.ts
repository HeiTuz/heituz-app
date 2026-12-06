import { ImageFormat, AlphaType, ColorType, FilterMode, MipmapMode, Skia, type SkImage, type SkPicture } from "@shopify/react-native-skia";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import { DEFAULT_MAX_EDGE } from "../../ui/src/lib/retouch/detectTypes";
import { scaleToMaxEdge } from "../../ui/src/lib/retouch/detectScale";
import { toImageUri } from "./firstFlow";
import {
  addColorParams, autoColor, autoInputSize, bakeLevelsTablePlanes, COLOR_PLAIN_SKSL, colorParamsForSliders, colorRuntimeEffect,
  colorUniforms, comboSmallRenderSize, grayworldSmallRgba, LUT_SIZE, clearLookTables, loadLookTable, makeLutImageFromPacked, makeTableImages,
  renderColorPass, webDownscaleRgba, type AutoColorResult,
} from "../modules/render/color";
import { softenAutoResult } from "../modules/render/color/softenAuto";
import { encodeSavePng } from "../modules/render/save";
import { encodeSaveJpeg } from "../modules/render/save/saveEncode";
import { addGenerationMetadata, hasGenerationMetadata } from "./generationMetadata";
import { renderSkinPass } from "../modules/render/skin/renderSkin";
import { normalizeSkinStage, skinStageActive } from "../modules/render/skin/skinRecipe";
import { prepareSkinPack } from "../modules/render/skinInput";
import { texturePackFromDetection } from "../modules/render/skinTextureInput";
import type { SkinPackInput } from "../modules/render/skin/skinPack";
import { MAP_HEIGHT, MAP_WIDTH, renderWarpMeshPicture, renderWarpMeshPreview, renderWarpWithSksl, type WarpMap } from "../modules/render/warp";
import { activeLook, hasShapeEdit, readPortraitInfo, warpRecipe, type EditValues } from "./editModel";
import { timeWarpPreview } from "./editorDragProbe";
import { createLookCache } from "./lookCache";
import { noteEditWritten } from "./writtenThisRun";

interface Vision extends HybridObject<{ ios: "c++"; android: "c++" }> {
  detectImage(path: string): Promise<ArrayBuffer>;
  prepareImage(path: string, outputPath: string): Promise<number[]>;
}
interface Retouch extends HybridObject<{ ios: "c++"; android: "c++" }> {
  createBuffer(): ArrayBuffer;
  composeDetected(recipe: string, detection: ArrayBuffer, buffer: ArrayBuffer): Promise<number[]>;
}

export type OpenPhoto = {
  source: SkImage;
  dimensions: Readonly<{ originalWidth: number; originalHeight: number; width: number; height: number }>;
  file: File;
  originalPath: string;
  generated: boolean;
};
export type Detection = {
  packet: ArrayBuffer;
  info: ReturnType<typeof readPortraitInfo>;
  skins: Map<number, Promise<SkinPackInput>>;
  textures: Map<number, ReturnType<typeof texturePackFromDetection>>;
};

let nextFile = 0;
let retouchBridge: Retouch | null = null;
let warpBuffer: ArrayBuffer | null = null;
let warpBufferBusy = false;
const previewCache = new WeakMap<OpenPhoto, Map<string, SkImage>>();
const token = () => `${Date.now()}-${++nextFile}`;
const fsPath = (uri: string) => uri.startsWith("file://") ? decodeURIComponent(uri.slice(7)) : uri;
const vision = () => NitroModules.createHybridObject<Vision>("VisionDetector");
const retouch = () => retouchBridge ?? (retouchBridge = NitroModules.createHybridObject<Retouch>("RetouchBridge"));

/** skinAfterWarp는 비교 하네스용이다. 켜면 데스크톱 순서(워프 -> 피부)로 그린다. 앱 기본은 피부 -> 워프다. */
/** frozenAuto: 레시피에 굳힌 자동 결과. 주면 기기에서 다시 재지 않고 이 숫자로 그린다(재생). */
export type RenderOptions = { dragging?: boolean; skinAfterWarp?: boolean; frozenAuto?: AutoColorResult };

export type PreviewOutput =
  | { kind: "image"; image: SkImage }
  | { kind: "picture"; picture: SkPicture; width: number; height: number };

function isCachedPreview(photo: OpenPhoto, image: SkImage): boolean {
  const cache = previewCache.get(photo);
  if (!cache) return false;
  for (const entry of cache.values()) {
    if (entry === image) return true;
  }
  return false;
}

export function disposePreview(photo: OpenPhoto, frame: PreviewOutput | null | undefined) {
  if (!frame) return;
  if (frame.kind === "picture") { frame.picture.dispose(); return; }
  if (frame.image !== photo.source && !isCachedPreview(photo, frame.image)) frame.image.dispose();
}

function resizeSkiaImage(decoded: SkImage, width: number, height: number, preferCpu = false): SkImage {
  const surface = preferCpu
    ? Skia.Surface.Make(width, height) ?? Skia.Surface.MakeOffscreen(width, height)
    : Skia.Surface.MakeOffscreen(width, height) ?? Skia.Surface.Make(width, height);
  if (!surface) throw new Error("사진을 열지 못했어요.");
  const paint = Skia.Paint();
  try {
    surface.getCanvas().drawImageRectOptions(
      decoded,
      Skia.XYWHRect(0, 0, decoded.width(), decoded.height()),
      Skia.XYWHRect(0, 0, width, height),
      FilterMode.Linear,
      MipmapMode.None,
      paint,
    );
    const snapshot = surface.makeImageSnapshot();
    const raster = snapshot.makeNonTextureImage();
    if (raster && raster !== snapshot) snapshot.dispose();
    return raster ?? snapshot;
  } finally {
    paint.dispose();
    surface.dispose();
  }
}

function openPhotoWithSkia(originalPath: string, file: File): OpenPhoto {
  const uri = toImageUri(originalPath);
  const generated = sourceGenerated(uri);
  const encoded = Skia.Data.fromBytes(new File(uri).bytesSync());
  let decoded: SkImage | null = null;
  try {
    decoded = Skia.Image.MakeImageFromEncoded(encoded);
    if (!decoded) throw new Error("사진을 열지 못했어요.");
    const originalWidth = decoded.width();
    const originalHeight = decoded.height();
    const { width, height } = scaleToMaxEdge(originalWidth, originalHeight, DEFAULT_MAX_EDGE);
    let source: SkImage;
    if (width === originalWidth && height === originalHeight) {
      source = decoded;
      decoded = null;
    } else {
      source = resizeSkiaImage(decoded, width, height);
    }
    return { source, dimensions: { originalWidth, originalHeight, width, height }, file, originalPath, generated };
  } finally {
    decoded?.dispose();
    encoded.dispose();
  }
}

export async function openPhoto(originalPath: string): Promise<OpenPhoto> {
  const dir = new Directory(Paths.cache, "preview");
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, token() + ".png");
  if (Platform.OS !== "ios" && Platform.OS !== "android") return openPhotoWithSkia(originalPath, file);
  try {
    const [originalWidth, originalHeight, width, height] = await vision().prepareImage(fsPath(originalPath), fsPath(file.uri));
    const generated = sourceGenerated(originalPath);
    const encoded = Skia.Data.fromBytes(file.bytesSync());
    try {
      const source = Skia.Image.MakeImageFromEncoded(encoded);
      if (!source) throw new Error("사진을 열지 못했어요.");
      return { source, dimensions: { originalWidth, originalHeight, width, height }, file, originalPath, generated };
    } finally {
      encoded.dispose();
    }
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}

/** 검출 패킷(.detect.bin과 같은 HTRD 바이트)에서 검출 상태를 만든다. 하네스는 저장된 패킷을 이 경로로 넣는다. */
export function detectionFromPacket(packet: ArrayBuffer): Detection {
  return { packet, info: readPortraitInfo(packet), skins: new Map(), textures: new Map() };
}

export async function detectPhoto(photo: OpenPhoto): Promise<Detection> {
  return detectionFromPacket(await vision().detectImage(fsPath(photo.originalPath)));
}

export function releasePhoto(photo: OpenPhoto) {
  // Canvas retains its own reference while a submitted drawing is in flight.
  for (const image of previewCache.get(photo)?.values() ?? []) image.dispose();
  previewCache.delete(photo);
  // 원본 SkImage도 GC에 맡기지 않고 놓는다. 호출 시점은 편집기가 내려가고 렌더 큐가 빈 뒤다(EditorScreen usePhoto).
  // Skia 2.14.0은 dispose를 두 번 불러도 안전하고, 이미 그리기 명령에 담긴 이미지는 Canvas가 자기 참조로 쥔다.
  photo.source.dispose();
  lookCache.release();
  if (photo.file.exists) photo.file.delete();
}

function rgbaInfo(width: number, height: number) {
  return { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul };
}

function rgba(image: SkImage): Uint8Array {
  const raw = image.readPixels(0, 0, rgbaInfo(image.width(), image.height()));
  if (!(raw instanceof Uint8Array)) throw new Error("사진의 색을 읽지 못했어요.");
  return raw;
}

function imageFromPixels(pixels: Uint8Array, width: number, height: number): SkImage {
  const premultiplied = pixels.slice();
  for (let i = 0; i < premultiplied.length; i += 4) {
    const a = premultiplied[i + 3] / 255;
    premultiplied[i] = Math.round(premultiplied[i] * a);
    premultiplied[i + 1] = Math.round(premultiplied[i + 1] * a);
    premultiplied[i + 2] = Math.round(premultiplied[i + 2] * a);
  }
  const bytes = Skia.Data.fromBytes(premultiplied);
  try {
    const image = Skia.Image.MakeImage({ ...rgbaInfo(width, height), alphaType: AlphaType.Premul }, bytes, width * 4);
    if (!image) throw new Error("보정한 사진을 그리지 못했어요.");
    return image;
  } finally {
    bytes.dispose();
  }
}

async function composeWarp<T>(
  edit: EditValues,
  selected: number,
  detection: Detection,
  dedicated: boolean,
  consume: (warp: WarpMap | null) => Promise<T> | T,
): Promise<T> {
  const bridge = retouch();
  const useShared = !dedicated && !warpBufferBusy;
  if (useShared) warpBufferBusy = true;
  try {
    const buffer = useShared ? (warpBuffer ??= bridge.createBuffer()) : bridge.createBuffer();
    const recipe = warpRecipe(edit, selected, detection.info.boundaries);
    const [status, heightScale] = await bridge.composeDetected(JSON.stringify(recipe), detection.packet, buffer);
    if (status < 0) throw new Error("얼굴과 몸 보정을 적용하지 못했어요.");
    const warp = status === 1 ? { width: MAP_WIDTH, height: MAP_HEIGHT, heightScale, data: new Float32Array(buffer) } : null;
    return await consume(warp);
  } finally {
    if (useShared) warpBufferBusy = false;
  }
}

function getSkin(detection: Detection, photo: OpenPhoto, selected: number) {
  const existing = detection.skins.get(selected);
  if (existing) return existing;
  const packet = new Uint8Array(detection.packet);
  const analysis = prepareSkinPack(photo.source, packet, selected, "face").catch((error: unknown) => {
    detection.skins.delete(selected);
    throw error;
  });
  detection.skins.set(selected, analysis);
  return analysis;
}

function previewSize(width: number, height: number, limit: number, heightScale: number) {
  const scaledHeight = Math.max(1, Math.round(height * heightScale));
  const scale = Math.min(1, limit / Math.max(width, scaledHeight));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(scaledHeight * scale))] as const;
}

function skinAdjustment(edit: EditValues) {
  return normalizeSkinStage(Object.fromEntries(Object.entries(edit.skin).map(([key, value]) => [key, value * edit.intensity / 100])));
}

function skinIsActive(edit: EditValues, selected: number, detection: Detection | null) {
  return Boolean(detection && detection.info.faces > selected && skinStageActive(skinAdjustment(edit)));
}

async function skinInput(photo: OpenPhoto, skin: ReturnType<typeof skinAdjustment>, selected: number, detection: Detection) {
  const pack = await getSkin(detection, photo, selected);
  let texture;
  if (skin.texture !== 0) {
    const pending = detection.textures.get(selected)
      ?? texturePackFromDetection(new Uint8Array(detection.packet), selected, "face");
    detection.textures.set(selected, pending);
    texture = await pending;
  }
  return { ...pack, texture };
}

async function skinImage(photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection | null) {
  const skin = skinAdjustment(edit);
  if (!detection || detection.info.faces <= selected || !skinStageActive(skin)) return photo.source;
  // 피부 마스크는 원본 사진 좌표를 쓴다. 같은 크기로 합성한 뒤 변형과 축소를 한 번만 한다.
  const result = renderSkinPass({ source: photo.source, pack: await skinInput(photo, skin, selected, detection), adjustment: skin });
  if (result.error) throw new Error(result.error);
  return result.pixels ? imageFromPixels(result.pixels, photo.source.width(), photo.source.height()) : photo.source;
}

/** 데스크톱 순서(워프 -> 피부) 비교용. 워프 맵을 피부 패스에 넘겨 한 번에 그린다. 앱 기본은 skinImage(피부 -> 워프)다. */
async function warpedSkinImage(
  photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection, warp: WarpMap, limit: number,
) {
  const skin = skinAdjustment(edit);
  const [width, height] = previewSize(photo.source.width(), photo.source.height(), limit, warp.heightScale);
  const result = renderSkinPass({
    source: photo.source, pack: await skinInput(photo, skin, selected, detection), adjustment: skin, warp, width, height,
  });
  if (result.error || !result.pixels) throw new Error(result.error ?? "피부를 그리지 못했어요.");
  return imageFromPixels(result.pixels, width, height);
}

function renderWarpRaster(
  source: SkImage, warp: WarpMap | null, width: number, height: number, dragging: boolean, mark?: () => void,
) {
  const identity = { width: 1, height: 1, heightScale: 1, data: Float32Array.of(0.5, 0.5) };
  const input = { source, map: warp ?? identity, outputWidth: width, outputHeight: height };
  if (warp && dragging) {
    mark?.();
    const result = renderWarpMeshPreview(input);
    mark?.();
    if (result.image) return result.image;
    if (!result.pixels) throw new Error(result.error ?? "보정을 그리지 못했어요.");
    return imageFromPixels(result.pixels, width, height);
  }
  // 원본에서 곧장 밉 트라이리니어로 줄이면 출력 칸과 밉 레벨 칸이 어긋나 흐려진다. 먼저 출력 가로 폭에 맞춰 줄이고(원본 표시와 같은 쌍선형) 거의 1:1로 변형한다.
  const shrink = !dragging && width < source.width();
  const base = shrink ? resizeSkiaImage(source, width, Math.max(1, Math.round(source.height() * width / source.width()))) : source;
  try {
    const result = renderWarpWithSksl({ ...input, source: base });
    if (!result.pixels) throw new Error(result.error ?? "보정을 그리지 못했어요.");
    return imageFromPixels(result.pixels, width, height);
  } finally {
    if (shrink) base.dispose();
  }
}

async function portraitFromWarp(
  photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection | null,
  warp: WarpMap | null, limit: number, cachePreview: boolean, dragging: boolean, mark?: () => void,
) {
  const source = await skinImage(photo, edit, selected, detection);
  const previewLimit = warp && dragging ? Math.min(limit, 480) : limit;
  const [width, height] = previewSize(source.width(), source.height(), previewLimit, warp?.heightScale ?? 1);
  if (!warp && width === source.width() && height === source.height()) return source;
  try {
    const key = `${width}x${height}`;
    const cached = cachePreview && !warp && source === photo.source ? previewCache.get(photo)?.get(key) : undefined;
    if (cached) return cached;
    const image = renderWarpRaster(source, warp, width, height, dragging, mark);
    if (cachePreview && Number.isFinite(limit) && !warp && source === photo.source) {
      const cache = previewCache.get(photo) ?? new Map<string, SkImage>();
      // 칸 높이가 패널마다 달라 키가 늘어난다. 한 크기만 쥐고 앞의 것은 놓는다(Canvas는 이미 낸 그림의 참조를 자기가 쥔다).
      for (const [other, stale] of cache) if (other !== key) { stale.dispose(); cache.delete(other); }
      cache.set(key, image);
      previewCache.set(photo, cache);
    }
    return image;
  } finally {
    if (source !== photo.source) source.dispose();
  }
}

async function portrait(
  photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection | null,
  limit: number, cachePreview: boolean, dragging: boolean, skinAfterWarp: boolean,
) {
  const mark = dragging ? timeWarpPreview() : undefined;
  const dedicated = !Number.isFinite(limit);
  if (detection && hasShapeEdit(edit)) {
    return composeWarp(edit, selected, detection, dedicated, (warp) => {
      mark?.();
      if (skinAfterWarp && warp && skinIsActive(edit, selected, detection)) {
        return warpedSkinImage(photo, edit, selected, detection, warp, limit);
      }
      return portraitFromWarp(photo, edit, selected, detection, warp, limit, cachePreview, dragging, mark);
    });
  }
  mark?.();
  return portraitFromWarp(photo, edit, selected, detection, null, limit, cachePreview, dragging, mark);
}

const channels = { lutMax: -1, strength: 0 };
/** 룩 표 이미지는 하나만 쥔다. 사진을 놓을 때(releasePhoto) 같이 놓는다(lookCache.ts). */
const lookCache = createLookCache<SkImage>({
  load: loadLookTable,
  make: (table) => makeLutImageFromPacked(table, LUT_SIZE),
  dispose: (image) => image.dispose(),
  clear: clearLookTables,
});
const zero = { temperature: 0, tint: 0, exposure: 0, contrast: 0, brightness: 0, saturation: 0 };
const autoCache = new WeakMap<OpenPhoto, Map<NonNullable<EditValues["auto"]>, AutoColorResult>>();

/** 다시 연 사진은 저장 때 굳힌 자동 결과를 먼저 넣어 두어, 미리보기와 저장이 기기에서 다시 재지 않고 같은 숫자를 쓰게 한다. */
export function seedAuto(photo: OpenPhoto, candidate: NonNullable<EditValues["auto"]>, result: AutoColorResult) {
  const book = autoCache.get(photo) ?? new Map();
  book.set(candidate, result);
  autoCache.set(photo, book);
}

/** 자동 후보의 측정값. 저장 때 레시피에 굳히려고 export한다. */
export function measure(photo: OpenPhoto, candidate: NonNullable<EditValues["auto"]>): AutoColorResult {
  const book = autoCache.get(photo) ?? new Map();
  const saved = book.get(candidate);
  if (saved) return saved;
  const source = photo.source;
  const full = { rgba: rgba(source), width: source.width(), height: source.height() };
  const { width, height } = autoInputSize(full.width, full.height);
  const input = webDownscaleRgba(full.rgba, full.width, full.height, width, height);
  let small: Uint8Array | undefined;
  if (candidate === "combo") {
    const gray = autoColor(input, "grayworld");
    const params = { ...zero, ...gray.color };
    const size = comboSmallRenderSize(full.width, full.height);
    small = grayworldSmallRgba(full, params, size.width, size.height)
      ?? renderColorPass({ source, params, look: channels }).pixels ?? undefined;
  }
  const result = softenAutoResult(autoColor({ ...input, grayWorldRenderRgba: small }, candidate));
  book.set(candidate, result);
  autoCache.set(photo, book);
  return result;
}

export async function renderPhoto(photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection | null, limit: number, options?: RenderOptions) {
  const look = activeLook(edit);
  const hasColor = !!edit.auto || !!look || Object.values(edit.color).some((value) => value !== 0);
  const dragging = options?.dragging === true && Number.isFinite(limit);
  const shaped = await portrait(photo, edit, selected, detection, limit, hasColor, dragging, options?.skinAfterWarp === true);
  if (!hasColor) return shaped;
  let tables: ReturnType<typeof makeTableImages> = null;
  try {
    const auto = edit.auto ? (options?.frozenAuto ?? measure(photo, edit.auto)) : null;
    const params = addColorParams(colorParamsForSliders(edit.color), auto?.color ?? null);
    tables = auto?.levelsRgb ? makeTableImages(bakeLevelsTablePlanes(auto.levelsRgb)) : null;
    const result = look
      ? await lookCache.use(look.id, (lut) => renderColorPass({
        source: shaped, params, look: { lutMax: LUT_SIZE - 1, strength: look.strength / 100 }, lut, tables,
      }))
      : renderColorPass({ source: shaped, params, look: channels, tables });
    if (!result.pixels) throw new Error(result.error ?? "색감을 적용하지 못했어요.");
    return imageFromPixels(result.pixels, shaped.width(), shaped.height());
  } finally {
    tables?.hi.dispose();
    tables?.lo.dispose();
    if (shaped !== photo.source && !isCachedPreview(photo, shaped)) shaped.dispose();
  }
}

async function tryRenderWarpPicture(
  photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection, limit: number,
): Promise<PreviewOutput | null> {
  const hasManualColor = Object.values(edit.color).some((value) => value !== 0);
  const colorEffect = hasManualColor ? colorRuntimeEffect(COLOR_PLAIN_SKSL) : null;
  if (hasManualColor && !colorEffect) return null;
  const uniforms = colorEffect ? colorUniforms(colorEffect, colorParamsForSliders(edit.color), channels, null) : undefined;
  const mark = timeWarpPreview();
  return composeWarp(edit, selected, detection, false, (warp) => {
    mark?.();
    if (!warp) return hasManualColor ? null : { kind: "image", image: photo.source };
    const [width, height] = previewSize(photo.source.width(), photo.source.height(), Math.min(limit, 480), warp.heightScale);
    const result = renderWarpMeshPicture({
      source: photo.source, map: warp, outputWidth: width, outputHeight: height,
      colorEffect, colorUniforms: uniforms,
    });
    mark?.();
    return result.picture ? { kind: "picture", picture: result.picture, width, height } : null;
  });
}

export async function renderPreview(
  photo: OpenPhoto, edit: EditValues, selected: number, detection: Detection | null,
  limit: number, options?: RenderOptions,
): Promise<PreviewOutput> {
  const dragging = options?.dragging === true && Number.isFinite(limit);
  if (dragging && edit.auto === null && !activeLook(edit) && detection && hasShapeEdit(edit) && !skinIsActive(edit, selected, detection)) {
    const pictured = await tryRenderWarpPicture(photo, edit, selected, detection, limit);
    if (pictured) return pictured;
  }
  return { kind: "image", image: await renderPhoto(photo, edit, selected, detection, limit, options) };
}

export async function encodePhotoPng(image: SkImage): Promise<Uint8Array> {
  const result = await encodeSavePng({ rgba: rgba(image), width: image.width(), height: image.height() });
  if (!result.bytes) throw new Error(result.error ?? "사진을 저장하지 못했어요.");
  return result.bytes;
}

const CLOUD_JPEG_ATTEMPTS: ReadonlyArray<{ edge: number; qualities: ReadonlyArray<number> }> = [
  { edge: 1600, qualities: [92, 86, 80] },
  { edge: 1280, qualities: [86, 78, 70] },
  { edge: 960, qualities: [80, 70, 60, 50] },
  { edge: 720, qualities: [70, 55] },
];

async function decodeCloudInput(path: string): Promise<SkImage> {
  const canPrepare = (Platform.OS === "android" || Platform.OS === "ios")
    && typeof NitroModules?.hasHybridObject === "function"
    && NitroModules.hasHybridObject("VisionDetector");
  if (!canPrepare) return imageFromPath(toImageUri(path));
  const dir = new Directory(Paths.cache, "cloud-input");
  dir.create({ idempotent: true, intermediates: true });
  const tmpFile = new File(dir, token() + ".png");
  try {
    await vision().prepareImage(fsPath(path), fsPath(tmpFile.uri));
    return imageFromPath(tmpFile.uri);
  } finally {
    if (tmpFile.exists) tmpFile.delete();
  }
}

function encodeCloudInputJpeg(image: SkImage): string {
  for (const { edge, qualities } of CLOUD_JPEG_ATTEMPTS) {
    const scale = Math.min(1, edge / Math.max(image.width(), image.height()));
    const width = Math.max(1, Math.round(image.width() * scale));
    const height = Math.max(1, Math.round(image.height() * scale));
    const resized = resizeSkiaImage(image, width, height, true);
    try {
      for (const quality of qualities) {
        const raw = resized.encodeToBase64(ImageFormat.JPEG, quality);
        const data = raw ? raw.replace(/\s+/g, "") : "";
        if (data && data.length <= 1_000_000) return data;
      }
    } finally {
      resized.dispose();
    }
  }
  throw new Error("입력 사진을 줄이지 못했어요. 다른 사진으로 시도해 주세요.");
}

export async function cloudInputJpeg(path: string): Promise<string> {
  const image = await decodeCloudInput(path);
  try {
    return encodeCloudInputJpeg(image);
  } finally {
    image.dispose();
  }
}

export function writeEditPng(bytes: Uint8Array): string {
  return writeEditFile(bytes, ".png");
}

/** 퀵 애니메이트 MP4. 보정본 PNG와 같은 폴더에 두되 사진 변환(JPEG)은 거치지 않는다. */
export function writeEditMp4(bytes: Uint8Array): string {
  return writeEditFile(bytes, ".mp4");
}

function writeEditFile(bytes: Uint8Array, extension: ".png" | ".mp4"): string {
  const dir = new Directory(Paths.document, "edits");
  dir.create({ idempotent: true, intermediates: true });
  const name = token() + extension;
  const file = new File(dir, name);
  // 쓰기 전에 알려 둔다. 목록에 오르기 전에 남은 파일 정리가 돌아도 이 파일은 건드리지 않는다.
  noteEditWritten(name);
  try {
    file.writeSync(bytes);
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
  return file.uri;
}

export function withGenerationMetadata(bytes: Uint8Array, format: "png" | "jpeg"): Uint8Array {
  const marked = addGenerationMetadata(bytes, format);
  if (!hasGenerationMetadata(marked, format)) throw new Error("생성 정보를 넣지 못했어요.");
  return marked;
}

export async function savePhoto(image: SkImage, generated = false) {
  const bytes = await encodePhotoPng(image);
  return writeEditPng(generated ? withGenerationMetadata(bytes, "png") : bytes);
}

export async function withPhotoJpeg(path: string, generated: boolean, consume: (path: string) => Promise<boolean>): Promise<boolean> {
  let image: SkImage | null = null;
  let file: File | null = null;
  try {
    image = imageFromPath(path);
    const encoded = encodeSaveJpeg({ rgba: rgba(image), width: image.width(), height: image.height() });
    if (!encoded.bytes) throw new Error(encoded.error ?? "사진을 저장하지 못했어요.");
    const bytes = generated ? withGenerationMetadata(encoded.bytes, "jpeg") : encoded.bytes;
    file = writeTempJpeg(bytes);
    return await consume(file.uri);
  } finally {
    image?.dispose();
    if (file?.exists) file.delete();
  }
}

function sourceGenerated(path: string): boolean {
  const file = new File(toImageUri(path));
  const handle = file.open();
  try {
    const [a, b] = handle.readBytesSync(2);
    const format = a === 0x89 && b === 0x50 ? "png" : a === 0xff && b === 0xd8 ? "jpeg" : null;
    return format !== null && hasGenerationMetadata(file.bytesSync(), format);
  } finally {
    handle.close();
  }
}

function imageFromPath(path: string): SkImage {
  const encoded = Skia.Data.fromBytes(new File(toImageUri(path)).bytesSync());
  try {
    const image = Skia.Image.MakeImageFromEncoded(encoded);
    if (!image) throw new Error("사진을 열지 못했어요.");
    return image;
  } finally {
    encoded.dispose();
  }
}

function writeTempJpeg(bytes: Uint8Array): File {
  const dir = new Directory(Paths.cache, "photo-jpeg");
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, token() + ".jpg");
  try {
    file.writeSync(bytes);
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
  return file;
}
