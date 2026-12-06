/**
 * V3 피부 패스 렌더(plan 8.2 V3). 정본 ui/src/lib/retouch/skinPipeline.ts run의
 * 순서를 그대로 옮긴 다중 패스다: 마스크 평면 리샘플 → sharpness(값이 0보다 클 때)
 * → fine 블러 → wide 블러(needWide) → combine → texture 패스(강도가 0.01보다 클
 * 때). 워프가 있으면 모든 복사 패스가 출력→원본 맵으로 읽는다(정본 sourceUv).
 *
 * 데스크톱과 다른 점은 두 가지다.
 * 1. 중간 타깃이 RGBA_8888이다. 데스크톱은 블러·sharpness 중간에 RGBA16F를 쓰는데,
 *    RN Skia 오프스크린은 8888이라 양자화 차이가 있다. 렌더 기준(ΔE00 평균 0.5,
 *    최대 2)이 이 차이를 흡수한다.
 * 2. 워프가 없을 때 소스 항등 복사(warped copy)와 m2·m3·fix의 su 표본은 uv가 같아
 *    결과가 동일하므로 소스를 그대로 쓴다.
 * 효과·이미지는 호출 한 번 안에서 만들고 전부 폐기한다. 제품 화면용 효과 캐시는
 * 하니스·앱 연결 단계에서 붙인다.
 */

import { AlphaType, ColorType, type SkImage, type SkRuntimeEffect } from '@shopify/react-native-skia';
import {
  bytesImage,
  createSession,
  disposeSession,
  drawPass,
  makeEffect,
  opaqueImage,
  planePair,
  releaseTracked,
  resampleTo,
  shaderFor,
  solidImage,
  track,
  type PlaneImagePair,
  type RenderSession,
  type WarpSetup,
} from './renderSession';
import { buildMipLevels } from '../warp/sourceMips';
import type { WarpMap } from '../warp/sourceUv';
import { makeWarpMapImages, validateSkinPack, type SkinPackInput } from './skinPack';
import { buildSkinPoreMaterial } from './skinPoreMaterial';
import { skinStageActive, skinTextureStrength, type SkinStageAdjustment } from './skinRecipe';
import { skinSharpnessSize, skinSharpnessStep } from './skinSharpness';
import { skinTextureWarpedRegion, type SurfaceRegion } from './skinTexturePack';
import { BLUR_SKSL, combineSksl, copySksl, SHARPNESS_COMPOSE_SKSL, SHARPNESS_GUIDE_SKSL } from './sksl';
import { ROI_CROP_SKSL, SURFACE_BLUR_SKSL, SURFACE_GAUSS_SKSL, surfaceCompositeSksl } from './skinSurfaceSksl';

/** 정본 skinMath.ts의 블러 시그마(얼굴 폭 비율). */
const SMALL_SIGMA = 0.012;
const LARGE_SIGMA = 0.035;
/** 정본 SkinTexturePipeline의 ROI 크기와 인자. */
const ROI_SIZE = 1000;
const NEGATIVE_MATERIAL = { radius: 4.93, threshold: 10.45, gaussOffset: 1.45 } as const;
const MASK_CROP = { radius: 0, threshold: 10.45, gaussOffset: 0 } as const;
/** 정본 buildSkinPoreMaterial({ size: 1000, seed: 20261018 }) 호출 값. */
const PORE_SEED = 20261018;
const PORE_MIP_DEPTH = Math.floor(Math.log2(ROI_SIZE)) + 1;

export interface SkinRenderInput {
  /** 원본(워프 전) 사진. RGBA8 이미지다. */
  readonly source: SkImage;
  readonly pack: SkinPackInput;
  /** 워프 맵(htr_compose_warp 계약). 없으면 uWarpEnabled=0 경로다. */
  readonly warp?: WarpMap | null;
  readonly adjustment: SkinStageAdjustment;
  /** 출력 크기. 기본은 소스 크기다. */
  readonly width?: number;
  readonly height?: number;
  /** sharpness 밴드 격자의 기준 크기(정본 fullWidth·fullHeight). 기본은 소스 크기다. */
  readonly fullWidth?: number;
  readonly fullHeight?: number;
}

/** pixels가 null이고 error도 null이면 슬라이더가 다 0이라 소스를 그대로 쓰는 자리다. */
export interface SkinRenderResult {
  readonly pixels: Uint8Array | null;
  readonly error: string | null;
}

const fail = (error: string): SkinRenderResult => ({ pixels: null, error });

/** 정본 blurred(): 가로 패스는 1/scale 타깃에 전체 시그마, 세로 패스는 같은 타깃에 축소 시그마. */
function blurTwoPass(
  session: RenderSession, effect: SkRuntimeEffect, dummyMask: SkImage,
  input: SkImage, mask: SkImage | null, sigmaPx: number,
): SkImage {
  const iw = input.width();
  const ih = input.height();
  const scale = Math.max(1, Math.min(4, Math.floor(iw / 1024)));
  const aw = Math.max(1, Math.round(iw / scale));
  const ah = Math.max(1, Math.round(ih / scale));
  const first = drawPass(session, aw, ah, effect, {
    uDir: [1 / iw, 0], uSigma: [sigmaPx], uPremult: [mask ? 1 : 0],
    uOutSize: [aw, ah], uInSize: [iw, ih], uMaskSize: mask ? [mask.width(), mask.height()] : [1, 1],
  }, () => [shaderFor(session, input), shaderFor(session, mask ?? dummyMask)]);
  const second = drawPass(session, aw, ah, effect, {
    uDir: [0, 1 / ah], uSigma: [Math.max(0.6, sigmaPx / scale)], uPremult: [0],
    uOutSize: [aw, ah], uInSize: [aw, ah], uMaskSize: [1, 1],
  }, () => [shaderFor(session, first), shaderFor(session, dummyMask)]);
  releaseTracked(session, first);
  return second;
}

/** 정본 sharpenSkin(): 밴드 격자의 guide 블러 뒤 tanh 한정 디테일을 섞는다. */
function sharpnessPass(
  session: RenderSession, effect: (key: string, source: string) => SkRuntimeEffect,
  copy: { plain: SkRuntimeEffect; warped: SkRuntimeEffect | null }, source: SkImage,
  sharp: SkImage, mask: SkImage, amount: number, fullWidth: number, fullHeight: number,
  width: number, height: number, warp: WarpSetup | null,
): SkImage {
  const size = skinSharpnessSize(fullWidth, fullHeight);
  const step = skinSharpnessStep(fullWidth, fullHeight);
  if (!size || !step) return sharp;
  const base = resampleTo(session, copy.plain, copy.warped, source, size[0], size[1], warp);
  const blur = drawPass(session, size[0], size[1], effect('sharpness-guide', SHARPNESS_GUIDE_SKSL), {
    uStep: [step[0], step[1]], uOutSize: [size[0], size[1]], uBaseSize: [size[0], size[1]],
  }, () => [shaderFor(session, base)]);
  const composed = drawPass(session, width, height, effect('sharpness-compose', SHARPNESS_COMPOSE_SKSL), {
    uAmount: [amount / 100], uOutSize: [width, height], uSSize: [sharp.width(), sharp.height()],
    uBaseSize: [size[0], size[1]], uBlurSize: [size[0], size[1]], uMaskSize: [mask.width(), mask.height()],
  }, () => [shaderFor(session, sharp), shaderFor(session, base), shaderFor(session, blur), shaderFor(session, mask)]);
  // base·blur는 compose가 읽은 뒤 필요 없다.
  releaseTracked(session, base);
  releaseTracked(session, blur);
  return composed;
}

/** 정본 combine 프로그램 호출. 주름·톤·눈·치아 등 범위 밖 키는 0으로 넣는다. */
function combinePass(
  session: RenderSession, effect: (key: string, source: string) => SkRuntimeEffect,
  pack: SkinPackInput, stage: SkinStageAdjustment, sharp: SkImage, fine: SkImage, wide: SkImage,
  mask: PlaneImagePair, fix: PlaneImagePair, m2: PlaneImagePair, m3: PlaneImagePair, grayDummy: SkImage,
  width: number, height: number, withWarp: boolean, warp: WarpSetup | null,
): SkImage {
  const source = withWarp ? combineSksl(true) : combineSksl(false);
  const named: Record<string, number[]> = {
    uOutSize: [width, height],
    uBlurSize: [fine.width(), fine.height()],
    uPlaneSize: [pack.width, pack.height],
    uSmooth: [stage.smooth / 100], uTone: [0], uEyes: [stage.eyeBrightness / 100], uCircles: [0],
    uTeeth: [0], uTeethD: [0], uBags: [0], uShine: [stage.shine / 100], uRadiance: [0], uRosy: [0],
    uIris: [0], uWhites: [0], uCleanse: [stage.whitesCleanse / 100],
    uForehead: [0], uGlabella: [0], uCrow: [0], uSmile: [0], uMarion: [0], uLips: [0],
    uLipMakeup: [stage.lipMakeup / 100],
    uCircleRatio: [pack.circleRatio], uMean: [pack.mean[0], pack.mean[1], pack.mean[2]],
  };
  if (withWarp && warp) named.uMapSize = [warp.width, warp.height];
  return drawPass(session, width, height, effect(withWarp ? 'combine-warp' : 'combine-plain', source), named, () => [
    shaderFor(session, sharp), shaderFor(session, fine), shaderFor(session, wide), shaderFor(session, mask.rgb),
    shaderFor(session, mask.alpha), shaderFor(session, fix.rgb), shaderFor(session, fix.alpha),
    shaderFor(session, m2.rgb), shaderFor(session, m2.alpha),
    shaderFor(session, m3.rgb), shaderFor(session, m3.alpha), shaderFor(session, grayDummy),
    ...(withWarp && warp ? warp.images.map((image) => shaderFor(session, image, true)) : []),
  ]);
}

/** 정본 roi.apply: region 자르고(쌍선형) 필요하면 surface blur를 지나간다. */
function roiPass(
  session: RenderSession, effect: (key: string, source: string) => SkRuntimeEffect,
  image: SkImage, region: SurfaceRegion, size: number,
  radius: number, threshold: number, gaussOffset: number,
): SkImage {
  const crop = drawPass(session, size, size, effect('roi-crop', ROI_CROP_SKSL), {
    uRegion: [region.left, region.top, region.width, region.height],
    uOutSize: [size, size], uSrcSize: [image.width(), image.height()],
  }, () => [shaderFor(session, image)]);
  if (radius <= 0 || threshold <= 0) return crop;
  const blur = effect('surface-blur', SURFACE_BLUR_SKSL);
  const first = drawPass(session, size, size, blur, {
    uStep: [radius / size, 0], uLimit: [threshold / 255], uPerChannel: [0],
    uOutSize: [size, size], uSrcSize: [size, size],
  }, () => [shaderFor(session, crop)]);
  const second = drawPass(session, size, size, blur, {
    uStep: [0, radius / size], uLimit: [threshold / 255], uPerChannel: [0],
    uOutSize: [size, size], uSrcSize: [size, size],
  }, () => [shaderFor(session, first)]);
  if (gaussOffset <= 0) return second;
  const gauss = effect('surface-gauss', SURFACE_GAUSS_SKSL);
  const third = drawPass(session, size, size, gauss, {
    uStep: [gaussOffset / size, 0], uOutSize: [size, size], uSrcSize: [size, size],
  }, () => [shaderFor(session, second)]);
  return drawPass(session, size, size, gauss, {
    uStep: [0, gaussOffset / size], uOutSize: [size, size], uSrcSize: [size, size],
  }, () => [shaderFor(session, third)]);
}

/** 정본 SkinSurfaceComposite.apply 호출(패스당 새 이미지가 나온다). */
function compositePass(
  session: RenderSession, effect: SkRuntimeEffect, source: SkImage, mask: SkImage,
  extraMask: SkImage, materialLevels: readonly SkImage[], region: SurfaceRegion,
  amount: number, width: number, height: number, texWidth: number, texHeight: number,
): SkImage {
  const named: Record<string, number[]> = {
    uRegion: [region.left, region.top, region.width, region.height],
    uAmount: [amount],
    uHasExtraMask: [1],
    uOutSize: [width, height],
    uSrcSize: [source.width(), source.height()],
    uMaskSize: [ROI_SIZE, ROI_SIZE],
    uExtraSize: [texWidth, texHeight],
    uMatSize: [ROI_SIZE, ROI_SIZE],
  };
  for (let k = 1; k < materialLevels.length; k += 1) {
    named['uLod' + k + 'Scale'] = [
      materialLevels[k].width() / materialLevels[0].width(),
      materialLevels[k].height() / materialLevels[0].height(),
    ];
  }
  return drawPass(session, width, height, effect, named, () => {
    const children = [shaderFor(session, source), shaderFor(session, mask), shaderFor(session, extraMask)];
    for (const level of materialLevels) children.push(shaderFor(session, level));
    return children;
  });
}

/** 정본 SkinTexturePipeline.run: 얼굴마다 crop → material → composite를 거친다. */
function texturePass(
  session: RenderSession, effect: (key: string, source: string) => SkRuntimeEffect,
  copy: { plain: SkRuntimeEffect; warped: SkRuntimeEffect | null }, pack: SkinPackInput,
  stage: SkinStageAdjustment, source: SkImage, width: number, height: number,
  withWarp: boolean, warp: WarpSetup | null, warpField: WarpMap | null,
): SkImage {
  const tex = pack.texture;
  if (!tex) return source;
  const positive = stage.texture > 0;
  const strength = skinTextureStrength(stage.texture);
  const blend = effect(positive ? 'composite-overlay' : 'composite-normal', surfaceCompositeSksl({ levels: positive ? PORE_MIP_DEPTH : 1, overlay: positive }));
  const extraImage = opaqueImage(session, tex.extraMask, tex.width, tex.height);
  const extraMask = withWarp ? resampleTo(session, copy.plain, copy.warped, extraImage, tex.width, tex.height, warp) : extraImage;
  let materialLevels: readonly SkImage[] = [];
  if (positive) {
    const bytes = buildSkinPoreMaterial({ size: ROI_SIZE, seed: PORE_SEED });
    const base = bytesImage(session, bytes, ROI_SIZE, ROI_SIZE);
    const levels = buildMipLevels(base, PORE_MIP_DEPTH);
    if (!levels) throw new Error('pore material 밉 사슬을 만들지 못했다');
    for (const level of levels) if (level !== base) track(session, level);
    materialLevels = levels;
  }
  let current = source;
  for (let index = 0; index < tex.faces.length; index += 1) {
    const face = tex.faces[index];
    const region = skinTextureWarpedRegion(face.region, warpField);
    const pair = opaqueImage(session, positive ? face.poreMask : face.mask, tex.width, tex.height);
    const imageMask = withWarp ? resampleTo(session, copy.plain, copy.warped, pair, tex.width, tex.height, warp) : pair;
    const mask = roiPass(session, effect, imageMask, region, ROI_SIZE, MASK_CROP.radius, MASK_CROP.threshold, MASK_CROP.gaussOffset);
    const levels = positive
      ? materialLevels
      : [roiPass(session, effect, current, region, ROI_SIZE, NEGATIVE_MATERIAL.radius, NEGATIVE_MATERIAL.threshold, NEGATIVE_MATERIAL.gaussOffset)];
    const next = compositePass(session, blend, current, mask, extraMask, levels, region, strength, width, height, tex.width, tex.height);
    // 얼굴별 입력은 composite가 읽은 뒤 필요 없다(소스면 목록에 없어 건너뛴다).
    releaseTracked(session, current);
    releaseTracked(session, pair);
    if (imageMask !== pair) releaseTracked(session, imageMask);
    releaseTracked(session, mask);
    if (!positive) releaseTracked(session, levels[0]);
    current = next;
  }
  for (const level of materialLevels) releaseTracked(session, level);
  releaseTracked(session, extraImage);
  if (extraMask !== extraImage) releaseTracked(session, extraMask);
  return current;
}

/** colorRenderProbe와 같은 읽기 규약(RGBA_8888 Unpremul, 위 행부터). */
function readBack(image: SkImage, width: number, height: number): Uint8Array | null {
  // 스냅숏에서 직접 읽는다. 이전 실기 붕괴의 진단 스택
  // (HeiTuzEngineHarness-2026-11-27-014930.ips)은 makeRasterImage→purge 경로에서
  // 관측됐고 원인은 확정되지 않았다. 래스터 사본을 추가로 만들지 않는 쪽을 택했고
  // GPU 읽기는 readPixels가 암시적 flush로 처리한다.
  const pixels = image.readPixels(0, 0, {
    width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul,
  });
  return pixels instanceof Uint8Array ? pixels : null;
}

/** 정본 run 지역 변수를 단계가 함께 쓰는 준비 상태다. */
interface RenderFrame {
  readonly session: RenderSession;
  readonly effect: (key: string, source: string) => SkRuntimeEffect;
  readonly copy: { plain: SkRuntimeEffect; warped: SkRuntimeEffect | null };
  readonly warpSetup: WarpSetup | null;
  readonly withWarp: boolean;
  readonly input: SkinRenderInput;
  readonly width: number;
  readonly height: number;
  readonly strength: number;
  readonly faceCount: number;
  readonly other: boolean;
}

/** 정본 프로그램 캐시와 워프 맵 이미지를 준비한다. */
function openFrame(session: RenderSession, input: SkinRenderInput, width: number, height: number): RenderFrame {
  const cache = new Map<string, SkRuntimeEffect>();
  const effect = (key: string, source: string): SkRuntimeEffect => {
    const found = cache.get(key);
    if (found) return found;
    const made = makeEffect(session, source);
    cache.set(key, made);
    return made;
  };
  const warp = input.warp ?? null;
  let warpSetup: WarpSetup | null = null;
  if (warp) {
    const maps = makeWarpMapImages(warp);
    if (!maps) throw new Error('워프 맵을 이미지로 만들지 못했다');
    warpSetup = { images: maps.images.map((image) => track(session, image)), width: maps.width, height: maps.height };
  }
  const withWarp = warpSetup != null;
  const copy = { plain: effect('copy-plain', copySksl(false)), warped: withWarp ? effect('copy-warp', copySksl(true)) : null };
  const stage = input.adjustment;
  const strength = skinTextureStrength(stage.texture);
  const faceCount = input.pack.texture ? input.pack.texture.faces.length : 0;
  const other = stage.smooth !== 0 || stage.shine !== 0 || stage.eyeBrightness !== 0 || stage.whitesCleanse !== 0 || stage.lipMakeup !== 0;
  return { session, effect, copy, warpSetup, withWarp, input, width, height, strength, faceCount, other };
}

interface PreparedMasks {
  readonly rgb: SkImage;
  readonly alpha: SkImage;
}

/** 정본 setPack+warped(copy, "m"): 분석 마스크 평면을 출력 크기로 리샘플한다. */
function prepareMasks(frame: RenderFrame): PreparedMasks {
  const pair = planePair(frame.session, frame.input.pack.mask);
  const rgb = resampleTo(frame.session, frame.copy.plain, frame.copy.warped, pair.rgb, frame.width, frame.height, frame.warpSetup);
  const alpha = resampleTo(frame.session, frame.copy.plain, frame.copy.warped, pair.alpha, frame.width, frame.height, frame.warpSetup);
  // 리샘플이 새 이미지를 만든 경우에만 쌍 원본을 놓는다(같은 객체면 건너뛴다).
  if (rgb !== pair.rgb) releaseTracked(frame.session, pair.rgb);
  if (alpha !== pair.alpha) releaseTracked(frame.session, pair.alpha);
  return { rgb, alpha };
}

/** 정본 run의 warped copy("s")와 sharpness: 소스를 출력 크기로 복사하고 디테일을 세운다. */
function sharpenStage(frame: RenderFrame, maskRgb: SkImage): SkImage {
  const source = frame.input.source;
  let sharp = frame.withWarp ? resampleTo(frame.session, frame.copy.plain, frame.copy.warped, source, frame.width, frame.height, frame.warpSetup) : source;
  if (frame.input.adjustment.sharpness > 0) {
    const sharpened = sharpnessPass(frame.session, frame.effect, frame.copy, source, sharp, maskRgb, frame.input.adjustment.sharpness, frame.input.fullWidth ?? source.width(), frame.input.fullHeight ?? source.height(), frame.width, frame.height, frame.warpSetup);
    // 이전 sharp는 compose가 읽은 뒤 필요 없다(소스면 목록에 없어 건너뛴다).
    releaseTracked(frame.session, sharp);
    sharp = sharpened;
  }
  return sharp;
}

/** 정본 run의 fine·wide 블러와 combine(합성). 입력은 여기서 마무리로 폐기한다. */
function combineStage(frame: RenderFrame, sharp: SkImage, masks: PreparedMasks): SkImage {
  const m2 = planePair(frame.session, frame.input.pack.mask2);
  const m3 = planePair(frame.session, frame.input.pack.mask3);
  const fix = frame.input.pack.fix ? planePair(frame.session, frame.input.pack.fix) : { rgb: solidImage(frame.session, 0), alpha: solidImage(frame.session, 0) };
  const blackDummy = solidImage(frame.session, 0);
  const grayDummy = solidImage(frame.session, 128);
  const blur = frame.effect('blur', BLUR_SKSL);
  // 정본 faceWidthPx = max(8, pack.faceWidth * width) 하한을 그대로 둔다.
  const faceWidthPx = Math.max(8, frame.input.pack.faceWidth * frame.width);
  const fine = blurTwoPass(frame.session, blur, blackDummy, sharp, null, faceWidthPx * SMALL_SIGMA);
  // needWide는 정본의 wrinkles·tone·eyeBags 조건 중 이번 범위에 남는 shine뿐이다.
  const wide = frame.input.adjustment.shine > 0 ? blurTwoPass(frame.session, blur, blackDummy, sharp, masks.rgb, faceWidthPx * LARGE_SIGMA) : fine;
  const result = combinePass(frame.session, frame.effect, frame.input.pack, frame.input.adjustment, sharp, fine, wide, masks, fix, m2, m3, grayDummy, frame.width, frame.height, frame.withWarp, frame.warpSetup);
  // combine 입력은 여기서 끝난다.
  releaseTracked(frame.session, sharp);
  releaseTracked(frame.session, fine);
  releaseTracked(frame.session, wide);
  releaseTracked(frame.session, masks.rgb);
  releaseTracked(frame.session, masks.alpha);
  releaseTracked(frame.session, fix.rgb);
  releaseTracked(frame.session, fix.alpha);
  releaseTracked(frame.session, m2.rgb);
  releaseTracked(frame.session, m2.alpha);
  releaseTracked(frame.session, m3.rgb);
  releaseTracked(frame.session, m3.alpha);
  releaseTracked(frame.session, blackDummy);
  releaseTracked(frame.session, grayDummy);
  return result;
}

/** 정본 textured(): texture 패스는 강도와 얼굴이 있을 때만 돈다. */
function textureStage(frame: RenderFrame, current: SkImage): SkImage {
  if (frame.strength > 0.01 && frame.faceCount > 0) {
    return texturePass(frame.session, frame.effect, frame.copy, frame.input.pack, frame.input.adjustment, current, frame.width, frame.height, frame.withWarp, frame.warpSetup, frame.input.warp ?? null);
  }
  return current;
}

/** 정리와 읽기: 결과 화소를 읽고 마지막 이미지를 놓는다. */
function finishRender(session: RenderSession, result: SkImage, width: number, height: number): SkinRenderResult {
  const pixels = readBack(result, width, height);
  releaseTracked(session, result);
  if (!pixels) return fail('렌더 결과를 읽어오지 못했다');
  return { pixels, error: null };
}

/** 검증과 패스스루 판정. null이면 렌더를 계속한다. */
function guardRender(input: SkinRenderInput, width: number, height: number): SkinRenderResult | null {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) return fail('출력 크기');
  const packError = validateSkinPack(input.pack);
  if (packError) return fail(packError);
  const stage = input.adjustment;
  if (!skinStageActive(stage)) return { pixels: null, error: null };
  const strength = skinTextureStrength(stage.texture);
  const faces = input.pack.texture ? input.pack.texture.faces.length : 0;
  const other = stage.smooth !== 0 || stage.shine !== 0 || stage.eyeBrightness !== 0 || stage.whitesCleanse !== 0 || stage.lipMakeup !== 0;
  if (!other && stage.sharpness === 0 && (strength <= 0.01 || faces === 0)) return { pixels: null, error: null };
  return null;
}

/**
 * V3 피부 7키 패스 렌더. 패스스루는 { pixels: null, error: null }이다. 정본 run 순서를
 * 마스크 준비 → sharpness → 합성(combine) → texture → 정리·읽기 단계로 나눠 부른다.
 */
export function renderSkinPass(input: SkinRenderInput): SkinRenderResult {
  const width = input.width ?? input.source.width();
  const height = input.height ?? input.source.height();
  const guard = guardRender(input, width, height);
  if (guard) return guard;
  const session = createSession();
  try {
    const frame = openFrame(session, input, width, height);
    const masks = prepareMasks(frame);
    const sharp = sharpenStage(frame, masks.rgb);
    const combined = frame.other ? combineStage(frame, sharp, masks) : sharp;
    if (!frame.other) {
      // texture 전용 경로는 리샘플한 마스크를 읽지 않는다(정본은 보호 마스크로만 둔다).
      releaseTracked(session, masks.rgb);
      releaseTracked(session, masks.alpha);
    }
    const textured = textureStage(frame, combined);
    return finishRender(session, textured, frame.width, frame.height);
  } catch (error) {
    // 개발 추적용: HostFunction·SkSL 컴파일 오류의 스택을 함께 남긴다.
    const stack = error instanceof Error && error.stack ? '\n' + error.stack : '';
    return { pixels: null, error: (error instanceof Error ? error.message : String(error)) + stack };
  } finally {
    disposeSession(session);
  }
}
