/**
 * mobile/engine-harness/resolutionProbe.ts — 원본 해상도 저장 한계(설계 0부 C3, 1부 C(2)).
 * openPhoto(prepareImage, 2048 상한)를 거치지 않고 합성 사진을 SkImage로 직접 읽어 renderPhoto(…, Infinity)를 부른다.
 * 앱의 저장 경로 그대로 렌더 -> encodePhotoPng -> (참고) encodeSaveJpeg 순서이고 단계별 시간을 돌려준다.
 * 한 번 띄울 때 사례 하나만 돌려서(호스트가 사례마다 앱을 다시 띄운다) 프로세스 메모리 피크가 사례별로 갈린다.
 * 모드 "surface"는 Skia.Surface.MakeOffscreen이 성공하는 최대 크기를 찾는다.
 * 합성본은 Lanczos 업스케일이라 화질 비교용이 아니다. jetsam 판정은 기기에서만 한다(W5).
 */
import { AlphaType, ColorType, ImageFormat, Skia, type SkImage } from "@shopify/react-native-skia";
import { Directory, File } from "expo-file-system";
import { parseEditRecipe } from "../../shared/retouch/editRecipe";
import { fromEditRecipe } from "../app/editRecipe";
import { neutralEdit, type EditValues } from "../app/editModel";
import { detectionFromPacket, disposePreview, encodePhotoPng, renderPhoto, type OpenPhoto } from "../app/photoEngine";
import { encodeSaveJpeg, SAVE_JPEG_QUALITY } from "../modules/render/save";
import { inputFile, readImage } from "./renderFiles";

export type ResolutionMode = "color" | "warp" | "warpSkin" | "all" | "surface";

export interface ResolutionCase {
  id: string;
  mode: ResolutionMode;
  /** renderPhoto를 부를 때 쓰는 합성본의 장변이다. 결과 크기가 이 값과 같은지 확인한다. surface 모드에서는 시도할 너비다. */
  edge: number;
  /** surface 모드에서 시도할 높이다. 없으면 edge와 같다. */
  height?: number;
  imagePath: string;
  detectionPath: string;
  recipePath: string;
}

const NEUTRAL_COLOR = neutralEdit.color;

function editFor(mode: Exclude<ResolutionMode, "surface">, base: EditValues): EditValues {
  if (mode === "color") return { ...base, face: {}, faceSides: undefined, body: {}, skin: {} };
  if (mode === "warp") return { ...base, color: NEUTRAL_COLOR, skin: {} };
  if (mode === "warpSkin") return { ...base, color: NEUTRAL_COLOR };
  return base;
}

function thumbnail(image: SkImage, edge: number): Uint8Array {
  const scale = Math.min(1, edge / Math.max(image.width(), image.height()));
  const width = Math.max(1, Math.round(image.width() * scale));
  const height = Math.max(1, Math.round(image.height() * scale));
  const surface = Skia.Surface.Make(width, height);
  if (!surface) throw new Error("썸네일 표면을 만들지 못했습니다");
  try {
    surface.getCanvas().drawImageRect(image, { x: 0, y: 0, width: image.width(), height: image.height() },
      { x: 0, y: 0, width, height }, Skia.Paint());
    const snapshot = surface.makeImageSnapshot();
    try {
      return snapshot.encodeToBytes(ImageFormat.PNG);
    } finally {
      snapshot.dispose();
    }
  } finally {
    surface.dispose();
  }
}

const tryOffscreen = (width: number, height: number): boolean => {
  try {
    const surface = Skia.Surface.MakeOffscreen(width, height);
    if (!surface) return false;
    surface.dispose();
    return true;
  } catch {
    return false;
  }
};

/**
 * 시뮬레이터 Metal은 텍스처 한 변이 8192를 넘으면 null이 아니라 앱을 abort시킨다(MTLTextureDescriptor 검증).
 * 그래서 한 번 띄울 때 크기 하나만 시도하고, 성공하면 결과 파일이 남고 죽으면 호스트가 "죽음"으로 읽는다.
 */
function surfaceAttempt(width: number, height: number) {
  console.log("[resolution-surface]", JSON.stringify({ width, height, trying: true }));
  const ok = tryOffscreen(width, height);
  console.log("[resolution-surface]", JSON.stringify({ width, height, ok }));
  return { width, height, ok };
}

type Stamp = () => number;

/** 저장 단계가 던져도(예: PNG 인코더의 화소 상한) 다음 단계를 이어 재서, 어디서 막히는지 한 번에 본다. */
async function encodeStages(image: SkImage, result: Record<string, unknown>, save: (stage: string) => void, lap: Stamp) {
  save("encoding-png");
  try {
    const png = await encodePhotoPng(image);
    Object.assign(result, { pngMs: lap(), pngBytes: png.byteLength });
  } catch (error) {
    Object.assign(result, { pngMs: lap(), pngBytes: null, pngError: String(error) });
  }
  save("encoding-jpeg");
  try {
    const pixels = image.readPixels(0, 0, { width: image.width(), height: image.height(), colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
    if (!(pixels instanceof Uint8Array)) throw new Error("렌더 결과를 읽지 못했습니다");
    lap();
    const jpeg = encodeSaveJpeg({ rgba: pixels, width: image.width(), height: image.height() }, SAVE_JPEG_QUALITY);
    Object.assign(result, { jpegMs: lap(), jpegBytes: jpeg.bytes?.byteLength ?? null, jpegError: jpeg.error ?? null });
  } catch (error) {
    Object.assign(result, { jpegMs: lap(), jpegBytes: null, jpegError: String(error) });
  }
}

export async function drawResolutionCase(sample: ResolutionCase, output: Directory) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 사례 이름");
  const timing = new File(output, `${sample.id}.timing.json`);
  if (sample.mode === "surface") {
    timing.writeSync(JSON.stringify({ id: sample.id, mode: sample.mode, ...surfaceAttempt(sample.edge, sample.height ?? sample.edge) }));
    return;
  }
  const recipe = parseEditRecipe(JSON.parse(inputFile(sample.recipePath).textSync()));
  const { edit: base } = fromEditRecipe(recipe);
  const edit = editFor(sample.mode, base);
  const packet = inputFile(sample.detectionPath).bytesSync();
  const detection = detectionFromPacket(packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength) as ArrayBuffer);
  const result: Record<string, unknown> = { id: sample.id, mode: sample.mode, edge: sample.edge };
  timing.writeSync(JSON.stringify({ ...result, stage: "start" }));
  let t = performance.now();
  const lap = () => { const now = performance.now(); const spent = now - t; t = now; return Math.round(spent); };
  const source = readImage(sample.imagePath);
  try {
    const [width, height] = [source.width(), source.height()];
    Object.assign(result, { sourceWidth: width, sourceHeight: height, readMs: lap() });
    const photo: OpenPhoto = {
      source, dimensions: { originalWidth: width, originalHeight: height, width, height },
      file: new File(output, "unused"), originalPath: sample.imagePath, generated: false,
    };
    // 단계마다 부분 결과를 먼저 남겨, 앱이 죽어도 어디까지 갔는지 호스트가 읽는다.
    const save = (stage: string) => timing.writeSync(JSON.stringify({ ...result, stage }));
    save("rendering");
    let image: SkImage;
    try {
      image = await renderPhoto(photo, edit, recipe.selectedFace, sample.mode === "color" ? null : detection, Infinity);
    } catch (error) {
      Object.assign(result, { renderMs: lap(), renderError: String(error) });
      save("failed");
      return;
    }
    try {
      Object.assign(result, { renderMs: lap(), outWidth: image.width(), outHeight: image.height() });
      await encodeStages(image, result, save, lap);
      new File(output, `${sample.id}.render.png`).writeSync(thumbnail(image, 256));
      save("done");
      console.log("[resolution]", JSON.stringify({ ...result, stage: "done" }));
    } finally {
      disposePreview(photo, { kind: "image", image });
    }
  } finally {
    source.dispose();
  }
}
