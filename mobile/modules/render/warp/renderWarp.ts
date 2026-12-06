/**
 * 두 렌더 방식을 같은 오프스크린 표면 위에서 그리고 픽셀을 읽어 돌려준다(plan 8.2 V2).
 * 하니스 진입점이 이 함수들로 실제 시뮬레이터 렌더를 만들고, verifyWarp.ts가 기대값과
 * 대조한다. pixels는 RGBA_8888 비선골(Unpremul) 행 우선 배열이다.
 *
 * SkSL 경로는 제품 기본(f32 비트 수송 3평면 + 수동 밉 트라이리니어)이다. 메시 경로는
 * 고정 함수 표본화라 밉을 넣을 수 없다(2.14에 밉 생성 API가 없다). 두 경로 모두
 * 예외가 나도 그때까지 만든 Skia 객체를 전부 dispose한다(캐시된 런타임 효과는
 * 캐시가 소유자라 예외 없다).
 */
import {
  AlphaType,
  BlendMode,
  ClipOp,
  ColorType,
  FilterMode,
  MipmapMode,
  Skia,
  TileMode,
  type SkCanvas,
  type SkImage,
  type SkPaint,
  type SkPicture,
  type SkRuntimeEffect,
  type SkShader,
  type SkSurface,
  VertexMode,
} from "@shopify/react-native-skia";
import { buildWarpMeshBands } from "./mesh";
import { buildPreviewMesh, previewMapShapeValid } from "./previewMesh";
import { mapToImagesF32 } from "./mapImage";
import { buildWarpSksl, warpUniforms } from "./sksl";
import { buildMipLevels, disposeMipLevels } from "./sourceMips";
import { requiredMipDepth } from "./mipDepth";
import { mapValidationError } from "./mapEncode";
import type { WarpMap } from "./sourceUv";

export interface RenderInput {
  map: WarpMap;
  source: SkImage;
  outputWidth: number;
  outputHeight: number;
}

export interface RenderResult {
  pixels: Uint8Array | null;
  error: string | null;
}

const fail = (error: string): RenderResult => ({ pixels: null, error });

const clampLinear = (image: SkImage) => image.makeShaderOptions(
  TileMode.Clamp,
  TileMode.Clamp,
  FilterMode.Linear,
  MipmapMode.None
);
const clampNearest = (image: SkImage) => image.makeShaderOptions(
  TileMode.Clamp,
  TileMode.Clamp,
  FilterMode.Nearest,
  MipmapMode.None
);
const warpUniformsFor = (input: RenderInput, srcLevels: SkImage[]) => {
  // 밉 좌표는 고정 배율이 아니라 실제 레벨 크기 비율을 쓴다(원본 홀수 크기 대응).
  const lodScales = srcLevels.slice(1).map((level) => ({
    width: level.width() / input.source.width(),
    height: level.height() / input.source.height(),
  }));
  return warpUniforms(
    { width: input.outputWidth, height: input.outputHeight },
    { width: input.source.width(), height: input.source.height() },
    { width: input.map.width, height: input.map.height },
    lodScales
  );
};

function readBack(
  surface: SkSurface,
  width: number,
  height: number,
  skipRasterCopy = false
): Uint8Array | null {
  const snapshot = surface.makeImageSnapshot();
  const image = skipRasterCopy ? snapshot : snapshot.makeNonTextureImage() ?? snapshot;
  const pixels = image.readPixels(0, 0, {
    width,
    height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  });
  if (image !== snapshot) image.dispose();
  snapshot.dispose();
  return pixels instanceof Uint8Array ? pixels : null;
}

function drawAndRead(
  surface: SkSurface,
  width: number,
  height: number,
  draw: (canvas: SkCanvas) => void
): RenderResult {
  const canvas = surface.getCanvas();
  canvas.clear(Skia.Color("#00000000"));
  draw(canvas);
  return { pixels: readBack(surface, width, height), error: null };
}

/** SkSL 런타임 효과는 깊이별로 캐시한다(프로세스 수명, 자원 정리 대상 아님). */
const effectCache = new Map<number, SkRuntimeEffect>();

function effectFor(depth: number): SkRuntimeEffect | null {
  const cached = effectCache.get(depth);
  if (cached) return cached;
  try {
    const effect = Skia.RuntimeEffect.Make(buildWarpSksl(depth));
    if (effect) effectCache.set(depth, effect);
    return effect;
  } catch {
    return null; // 컴파일 실패·예외는 캐시하지 않는다.
  }
}

interface SkslResources {
  surface: SkSurface;
  effect: SkRuntimeEffect;
  mapImages: SkImage[];
  srcLevels: SkImage[];
}

/** SkSL 경로의 자원을 만들고, 중간에 실패하면 만든 것만 폐기한다. */
function acquireSksl(input: RenderInput): SkslResources | { error: string } {
  const surface = Skia.Surface.MakeOffscreen(
    input.outputWidth,
    input.outputHeight
  );
  if (!surface) return { error: "오프스크린 표면을 만들지 못했다" };
  const depth = requiredMipDepth(
    input.map,
    input.source.width(),
    input.source.height(),
    input.outputWidth,
    input.outputHeight
  );
  const effect = effectFor(depth);
  if (!effect) {
    surface.dispose();
    return { error: "SkSL 런타임 효과(밉 레벨 " + depth + ")를 컴파일하지 못했다" };
  }
  const mapImages = mapToImagesF32(input.map);
  if (!mapImages) {
    surface.dispose();
    return { error: "W 맵 이미지를 만들지 못했다" };
  }
  const srcLevels = buildMipLevels(input.source, depth);
  if (!srcLevels) {
    for (const image of mapImages) image.dispose();
    surface.dispose();
    return { error: "밉 레벨을 만들지 못했다" };
  }
  return { surface, effect, mapImages, srcLevels };
}

/** 메시 띠를 그린다. 버텍스는 그릴 때마다 폐기한다. */
function drawMeshBands(
  surface: SkSurface,
  input: RenderInput,
  paint: SkPaint,
  preview: boolean
): void {
  const meshInput = {
    map: input.map,
    outputWidth: input.outputWidth,
    outputHeight: input.outputHeight,
    sourceWidth: input.source.width(),
    sourceHeight: input.source.height(),
    subdiv: 1,
  };
  const bands = preview ? [buildPreviewMesh(meshInput)] : buildWarpMeshBands(meshInput).bands;
  const canvas = surface.getCanvas();
  canvas.clear(Skia.Color("#00000000"));
  for (const band of bands) {
    const vertices = Skia.MakeVertices(
      VertexMode.Triangles,
      band.positions,
      band.textures,
      undefined,
      band.indices,
      true
    );
    try {
      canvas.drawVertices(vertices, BlendMode.SrcOver, paint);
    } finally {
      vertices.dispose();
    }
  }
}

/** (나) 맵을 이미지 자식으로 받는 SkSL 런타임 셰이더. sourceUv 쌍선형을 그대로 옮긴다. */
export function renderWarpWithSksl(input: RenderInput): RenderResult {
  const invalid = mapValidationError(input.map);
  if (invalid) return fail("W 맵이 유효하지 않다: " + invalid);
  const got = acquireSksl(input);
  if ("error" in got) return fail(got.error);
  const { surface, effect, mapImages, srcLevels } = got;
  const srcShaders = srcLevels.map(clampLinear);
  const mapShaders = mapImages.map(clampNearest);
  try {
    const uniforms = warpUniformsFor(input, srcLevels);
    const paint = Skia.Paint();
    try {
      paint.setShader(
        effect.makeShaderWithChildren(uniforms, [...srcShaders, ...mapShaders])
      );
      return drawAndRead(
        surface,
        input.outputWidth,
        input.outputHeight,
        (canvas) => canvas.drawPaint(paint)
      );
    } finally {
      paint.dispose();
    }
  } catch (error) {
    return fail("SkSL 렌더 예외: " + String(error));
  } finally {
    for (const shader of [...srcShaders, ...mapShaders]) shader.dispose();
    disposeMipLevels(srcLevels, input.source);
    for (const image of mapImages) image.dispose();
    surface.dispose();
  }
}

/** (가) Vertices 메시. 꼭짓점을 칸 중심에 두고 가장자리 한 겹으로 변위를 연장하며,
 * 행 띠로 나눠 그린다. */
export function renderWarpWithMesh(input: RenderInput): RenderResult {
  const result = renderMesh(input, false);
  return { pixels: result.pixels, error: result.error };
}

/** 드래그 미리보기는 래스터 이미지를 반환하고, 실패하면 기존 픽셀 출력을 쓴다. */
export function renderWarpMeshPreview(input: RenderInput): RenderResult & { image: SkImage | null } {
  return renderMesh(input, true);
}

export interface MeshPictureInput extends RenderInput {
  colorEffect?: SkRuntimeEffect | null;
  colorUniforms?: number[];
}

export interface MeshPictureResult {
  picture: SkPicture | null;
  error: string | null;
}

/** 드래그 미리보기용 메시를 SkPicture로 직접 녹화한다(오프스크린 표면·readback 생략). */
export function renderWarpMeshPicture(input: MeshPictureInput): MeshPictureResult {
  if (!previewMapShapeValid(input.map)) {
    return { picture: null, error: "W 맵이 유효하지 않다: 크기 또는 데이터" };
  }
  const srcShader = clampLinear(input.source);
  if (!srcShader) return { picture: null, error: "소스 셰이더를 만들지 못했다" };
  let colorShader: SkShader | null = null;
  const paint = Skia.Paint();
  const recorder = Skia.PictureRecorder();
  let vertices: ReturnType<typeof Skia.MakeVertices> | null = null;
  try {
    colorShader = input.colorEffect && input.colorUniforms
      ? input.colorEffect.makeShaderWithChildren(input.colorUniforms, [srcShader])
      : null;
    paint.setShader(colorShader ?? srcShader);
    const band = buildPreviewMesh({
      map: input.map,
      outputWidth: input.outputWidth,
      outputHeight: input.outputHeight,
      sourceWidth: input.source.width(),
      sourceHeight: input.source.height(),
      subdiv: 1,
    });
    vertices = Skia.MakeVertices(
      VertexMode.Triangles,
      band.positions,
      band.textures,
      undefined,
      band.indices,
      true,
    );
    const bounds = Skia.XYWHRect(0, 0, input.outputWidth, input.outputHeight);
    const canvas = recorder.beginRecording(bounds);
    canvas.save();
    canvas.clipRect(bounds, ClipOp.Intersect, false);
    canvas.drawVertices(vertices, BlendMode.SrcOver, paint);
    canvas.restore();
    return { picture: recorder.finishRecordingAsPicture(), error: null };
  } catch (error) {
    return { picture: null, error: "메시 픽처 렌더 예외: " + String(error) };
  } finally {
    vertices?.dispose();
    recorder.dispose();
    paint.dispose();
    colorShader?.dispose();
    srcShader.dispose();
  }
}

function meshRasterSnapshot(surface: SkSurface): SkImage | null {
  let snapshot: SkImage | null = null;
  let image: SkImage | null = null;
  try {
    surface.flush();
    snapshot = surface.makeImageSnapshot();
    image = snapshot.makeNonTextureImage();
    return image;
  } catch {
    return null;
  } finally {
    if (snapshot && snapshot !== image) snapshot.dispose();
  }
}

function renderMesh(input: RenderInput, imageOutput: boolean): RenderResult & { image: SkImage | null } {
  const invalid = imageOutput ? (previewMapShapeValid(input.map) ? null : "크기 또는 데이터") : mapValidationError(input.map);
  if (invalid) return { ...fail("W 맵이 유효하지 않다: " + invalid), image: null };
  const surface = Skia.Surface.MakeOffscreen(
    input.outputWidth,
    input.outputHeight
  );
  if (!surface) return { ...fail("오프스크린 표면을 만들지 못했다"), image: null };
  const srcShader = input.source.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None
  );
  const paint = Skia.Paint();
  paint.setShader(srcShader);
  try {
    drawMeshBands(surface, input, paint, imageOutput);
    const image = imageOutput ? meshRasterSnapshot(surface) : null;
    return {
      image,
      pixels: image ? null : readBack(surface, input.outputWidth, input.outputHeight, imageOutput),
      error: null,
    };
  } catch (error) {
    return { ...fail("메시 렌더 예외: " + String(error)), image: null };
  } finally {
    paint.dispose();
    srcShader.dispose();
    surface.dispose();
  }
}
