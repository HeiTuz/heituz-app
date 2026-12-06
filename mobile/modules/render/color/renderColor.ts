/**
 * V1 색감 패스의 오프스크린 렌더(plan 8.2 V1, renderWarp.ts와 같은 구조).
 * 출력 크기는 소스 크기다(색감 패스에는 변형이 없다). 그림이 끝나면 표면·셰이더·
 * 페인트·스냅샷 Skia 객체를 전부 dispose한다(런타임 효과는 캐시 소유자라 유지한다).
 * 입력 이미지(lut·tables)는 호출자 소유라 여기서 dispose하지 않는다.
 * pixels는 RGBA_8888 비선골(Unpremul) 행우선 배열이다.
 */

import {
  AlphaType,
  ColorType,
  FilterMode,
  MipmapMode,
  Skia,
  TileMode,
  type SkImage,
  type SkRuntimeEffect,
  type SkShader,
  type SkSurface,
} from "@shopify/react-native-skia";
import type { ColorParams } from "./colorParams";
import {
  lutImageDims,
  toRgba8LayerArray,
  type ParsedCube,
} from "./lookLut";
import {
  COLOR_LOOK_ONLY_SKSL,
  COLOR_PLAIN_SKSL,
  COLOR_SKSL,
  COLOR_TABLES_SKSL,
  colorUniforms,
  type LookState,
  type TablesState,
} from "./sksl";
import type { TablePlanes } from "./tableLut";

export interface ColorRenderInput {
  source: SkImage;
  params: ColorParams;
  look: LookState;
  /** look.lutMax >= 0일 때 필요. makeLutImage 계열로 만든 RGBA8 2D 이미지다. */
  lut?: SkImage | null;
  /** levels 표가 있을 때 필요. makeTableImages로 만든 16비트 두 평면 이미지다. */
  tables?: TablesState | null;
}

export interface ColorRenderResult {
  pixels: Uint8Array | null;
  error: string | null;
}

const fail = (error: string): ColorRenderResult => ({ pixels: null, error });

/**
 * Skia.Data.fromBytes는 바이트를 복사해 SkData를 만들고, MakeImage(SkImages::RasterFromData)는 그 SkData를 복사하지 않고 참조한다.
 * JS 쪽 Data 핸들을 쥐고 있으면 image.dispose() 뒤에도 GC가 핸들을 거둘 때까지 픽셀이 남으니 만든 뒤 바로 놓는다(이미지는 참조를 유지한다).
 */
function imageFromBytes(info: Parameters<typeof Skia.Image.MakeImage>[0], bytes: Uint8Array, bytesPerRow: number): SkImage | null {
  const data = Skia.Data.fromBytes(bytes);
  try {
    return Skia.Image.MakeImage(info, data, bytesPerRow);
  } finally {
    data.dispose();
  }
}

function makeLutImageFromBytes(packed: Uint8Array, size: number): SkImage | null {
  const dims = lutImageDims(size);
  if (packed.length !== dims.width * dims.height * 4) return null;
  const info = {
    width: dims.width,
    height: dims.height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Opaque,
  };
  return imageFromBytes(info, packed, dims.bytesPerRow);
}

/** 파싱한 .cube를 RGBA8 64×4096 2D 이미지로 만든다(lutImageDims 레이아웃). */
export function makeLutImage(cube: ParsedCube): SkImage | null {
  return makeLutImageFromBytes(toRgba8LayerArray(cube), cube.size);
}

/** 이미지 패퍼된 RGBA8 계층(64³, 레시피 filter.rgba의 decode 결과)을 그대로 이미지로 만든다. */
export function makeLutImageFromPacked(packed: Uint8Array, size = 64): SkImage | null {
  return makeLutImageFromBytes(packed, size);
}

/** levels 표 16비트 두 평면을 RGBA8 이미지(4096×1 두 장)로 만든다. max는 size - 1이다. */
export function makeTableImages(table: TablePlanes): TablesState | null {
  const info = {
    width: table.size,
    height: 1,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Opaque,
  };
  const hi = imageFromBytes(info, table.hi, table.size * 4);
  if (!hi) return null;
  const lo = imageFromBytes(info, table.lo, table.size * 4);
  if (!lo) {
    hi.dispose();
    return null;
  }
  return { hi, lo, max: table.size - 1 };
}

/** 표를 Nearest로 올리는 셰이더(SkSL의 텍셀 센터 eval 좌표와 짝을 이룬다). */
export function makeLutShader(image: SkImage): SkShader | null {
  return image.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Nearest,
    MipmapMode.None,
  );
}

/** 소스 사진을 Clamp·Linear로 올리는 셰이더(데스크톱 texture(uSrc, uv)와 같은 표본화). */
export function makeSourceShader(source: SkImage): SkShader | null {
  return source.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );
}

function readBack(surface: SkSurface, width: number, height: number): Uint8Array | null {
  const snapshot = surface.makeImageSnapshot();
  const image = snapshot.makeNonTextureImage() ?? snapshot;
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

/** SkSL 런타임 효과는 셰이더 원문별로 캐시한다(프로세스 수명, 자원 정리 대상 아님). */
const effectCache = new Map<string, SkRuntimeEffect>();

export function colorRuntimeEffect(sksl: string): SkRuntimeEffect | null {
  const cached = effectCache.get(sksl);
  if (cached) return cached;
  try {
    const effect = Skia.RuntimeEffect.Make(sksl);
    if (effect) effectCache.set(sksl, effect);
    return effect;
  } catch {
    return null;
  }
}

function buildColorChildren(input: ColorRenderInput, lookOn: boolean, tables: TablesState | null): SkShader[] | null {
  const srcShader = makeSourceShader(input.source);
  const lutShader = lookOn && input.lut ? makeLutShader(input.lut) : null;
  const tablesHiShader = tables ? makeLutShader(tables.hi) : null;
  const tablesLoShader = tables ? makeLutShader(tables.lo) : null;
  if (!srcShader || (lookOn && !lutShader) || (tables && (!tablesHiShader || !tablesLoShader))) {
    tablesHiShader?.dispose();
    tablesLoShader?.dispose();
    lutShader?.dispose();
    srcShader?.dispose();
    return null;
  }
  const children = [srcShader];
  if (lutShader) children.push(lutShader);
  if (tablesHiShader && tablesLoShader) children.push(tablesHiShader, tablesLoShader);
  return children;
}

/** V1 색감 패스 렌더. 룩·표 사용 여부에 따라 4가지 셰이더판 중 하나로 그린다. */
export function renderColorPass(input: ColorRenderInput): ColorRenderResult {
  const width = input.source.width();
  const height = input.source.height();
  const surface = Skia.Surface.MakeOffscreen(width, height);
  if (!surface) return fail("오프스크린 표면을 만들지 못했다");
  const lookOn = input.look.lutMax >= 0;
  const tables = input.tables ?? null;
  if (lookOn && input.lut == null) {
    surface.dispose();
    return fail("룩 LUT 이미지가 필요하다");
  }
  const sksl = lookOn && tables ? COLOR_SKSL : lookOn ? COLOR_LOOK_ONLY_SKSL : tables ? COLOR_TABLES_SKSL : COLOR_PLAIN_SKSL;
  const effect = colorRuntimeEffect(sksl);
  if (!effect) {
    surface.dispose();
    return fail("SkSL 런타임 효과를 컴파일하지 못했다");
  }
  const children = buildColorChildren(input, lookOn, tables);
  if (!children) {
    surface.dispose();
    return fail("자식 셰이더를 만들지 못했다");
  }
  const paint = Skia.Paint();
  paint.setShader(effect.makeShaderWithChildren(colorUniforms(effect, input.params, input.look, tables), children));
  const canvas = surface.getCanvas();
  canvas.clear(Skia.Color("#00000000"));
  canvas.drawPaint(paint);
  const pixels = readBack(surface, width, height);
  paint.dispose();
  for (const child of children) child.dispose();
  surface.dispose();
  return { pixels, error: null };
}
