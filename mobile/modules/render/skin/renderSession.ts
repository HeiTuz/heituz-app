/**
 * 피부 렌더의 세션·그리기 공통부(renderSkin.ts에서 옮긴 것). 세션은 호출 한 번의
 * 자원 목록이고, drawPass는 그린 뒤 자식 셰이더·페인트·효과 셰이더를 즉시 놓는다.
 * 이전 실기 붕괴(진단 HeiTuzEngineHarness-2026-11-27-014930.ips)는 자원 캐시
 * purge 중 관측됐고 원인은 확정되지 않았다. 살아 있는 자원 수를 줄이는 쪽으로
 * 즉시 해제와 앞당긴 폐기를 둔다.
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
} from '@shopify/react-native-skia';
import { makePlaneImages, opaquePlaneImage, type SkinPlane } from './skinPack';

export interface RenderSession {
  readonly disposables: { dispose(): void }[];
}

export interface WarpSetup {
  readonly images: readonly SkImage[];
  readonly width: number;
  readonly height: number;
}

/** 분석 평면의 불투명 이미지 쌍(RGB 채널 + 네 번째 채널 회색 평면). */
export interface PlaneImagePair {
  readonly rgb: SkImage;
  readonly alpha: SkImage;
}

export function createSession(): RenderSession {
  return { disposables: [] };
}

export function track<T extends { dispose(): void }>(session: RenderSession, item: T): T {
  session.disposables.push(item);
  return item;
}

export function disposeSession(session: RenderSession): void {
  for (const item of session.disposables) item.dispose();
}

/** 중간 자원의 앞당긴 폐기. 목록에 없는 호출자 소유(소스 등)는 건드리지 않는다. */
export function releaseTracked(session: RenderSession, item: { dispose(): void }): void {
  const index = session.disposables.indexOf(item);
  if (index < 0) return;
  session.disposables.splice(index, 1);
  item.dispose();
}

export function makeEffect(session: RenderSession, source: string): SkRuntimeEffect {
  const effect = Skia.RuntimeEffect.Make(source);
  if (!effect) throw new Error('SkSL 런타임 효과를 컴파일하지 못했다');
  return track(session, effect);
}

export function shaderFor(session: RenderSession, image: SkImage, nearest = false): SkShader {
  const shader = image.makeShaderOptions(
    TileMode.Clamp, TileMode.Clamp, nearest ? FilterMode.Nearest : FilterMode.Linear, MipmapMode.None,
  );
  if (!shader) throw new Error('자식 셰이더를 만들지 못했다');
  // 자식 셰이더는 한 번의 drawPass에서만 쓰고, drawPass가 그린 뒤 폐기한다(소유 이전).
  return shader;
}

/** colorUniforms와 같은 규약: 이름으로 유니폼 슬롯을 채운다. 목록 밖 이름은 오타다. */
export function fillUniforms(effect: SkRuntimeEffect, named: Record<string, number[]>): number[] {
  const out = new Array<number>(effect.getUniformFloatCount()).fill(0);
  for (let i = 0; i < effect.getUniformCount(); i += 1) {
    const uniform = effect.getUniform(i);
    const values = named[effect.getUniformName(i)];
    if (!values) throw new Error('알 수 없는 셰이더 uniform ' + effect.getUniformName(i));
    const width = uniform.columns * uniform.rows;
    for (let k = 0; k < values.length && k < width; k += 1) out[uniform.slot + k] = values[k];
  }
  return out;
}

export function planePair(session: RenderSession, plane: SkinPlane): PlaneImagePair {
  const pair = makePlaneImages(plane);
  if (!pair) throw new Error('평면 이미지를 만들지 못했다');
  return { rgb: track(session, pair.rgb), alpha: track(session, pair.alpha) };
}

export function bytesImage(session: RenderSession, bytes: Uint8Array, width: number, height: number): SkImage {
  // Data는 이미지가 참조하므로 만든 뒤 바로 놓는다(colorRenderProbe 규약).
  const data = Skia.Data.fromBytes(bytes);
  try {
    const image = Skia.Image.MakeImage(
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque },
      data, width * 4,
    );
    if (!image) throw new Error('바이트 이미지를 만들지 못했다');
    return track(session, image);
  } finally {
    data.dispose();
  }
}

/** a=255인 texture 팩 마스크 평면(extraMask·mask·poreMask)은 Opaque 한 장이면 충분하다. */
export function opaqueImage(session: RenderSession, bytes: Uint8Array, width: number, height: number): SkImage {
  const image = opaquePlaneImage(bytes, width, height);
  if (!image) throw new Error('텍스처 이미지를 만들지 못했다');
  return track(session, image);
}

export function solidImage(session: RenderSession, value: number): SkImage {
  return bytesImage(session, new Uint8Array([value, value, value, 255]), 1, 1);
}

export function drawPass(
  session: RenderSession, width: number, height: number, effect: SkRuntimeEffect,
  named: Record<string, number[]>, children: () => readonly SkShader[],
): SkImage {
  const surface = Skia.Surface.MakeOffscreen(width, height);
  if (!surface) throw new Error('오프스크린 표면을 만들지 못했다');
  try {
    // 자식 셰이더는 표면이 만들어진 뒤에 만든다. 표면이 실패하면 놓을 자식도 없다.
    const made = children();
    const paint = Skia.Paint();
    let shader: SkShader | null = null;
    try {
      shader = effect.makeShaderWithChildren(fillUniforms(effect, named), [...made]);
      paint.setShader(shader);
      const canvas = surface.getCanvas();
      canvas.clear(Skia.Color('#00000000'));
      canvas.drawPaint(paint);
    } finally {
      // 셰이더 조립·그리기가 실패해도 자식·페인트·효과 셰이더를 놓는다. 해제 순서는
      // 성공 경로(그린 뒤 자식 → 페인트 → 효과 셰이더)와 같다.
      for (const child of made) child.dispose();
      paint.dispose();
      shader?.dispose();
    }
    const snapshot = surface.makeImageSnapshot();
    if (!snapshot) throw new Error('렌더 결과를 잠그지 못했다');
    return track(session, snapshot);
  } finally {
    surface.dispose();
  }
}

/** 정본 warped(): 같은 크기 항등 복사는 소스를 그대로 쓴다. */
export function resampleTo(
  session: RenderSession, plain: SkRuntimeEffect, warped: SkRuntimeEffect | null,
  image: SkImage, width: number, height: number, warp: WarpSetup | null,
): SkImage {
  if (!warp && image.width() === width && image.height() === height) return image;
  const named: Record<string, number[]> = { uOutSize: [width, height], uSize: [image.width(), image.height()] };
  if (warp) {
    if (!warped) throw new Error('워프 복사 효과가 없다');
    named.uMapSize = [warp.width, warp.height];
    return drawPass(session, width, height, warped, named, () => {
      const children = [shaderFor(session, image)];
      for (const mapImage of warp.images) children.push(shaderFor(session, mapImage, true));
      return children;
    });
  }
  return drawPass(session, width, height, plain, named, () => [shaderFor(session, image)]);
}
