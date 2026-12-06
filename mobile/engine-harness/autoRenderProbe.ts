/**
 * mobile/engine-harness/autoRenderProbe.ts — V1 자동 색감 사례 렌더 probe(plan 8.2 V1).
 * render-manifest.json의 v1 자동 사례 8건(사진 2장 × levels·grayworld·combo + 결합 2건)을
 * 사진에서 직접 계산해 실제로 렌더한다. 웹 원본 scripts/retouch-golden/renderDriver.mjs 계약:
 * - 자동 입력은 장변 512 축소본이다(ED-2).
 * - combo는 grayworld 렌더 소형본에서 levels를 다시 잰다. 축소가 필요하면 모듈의 CPU
 *   trilinear 재현(웹 WebGL: LINEAR_MIPMAP_LINEAR + generateMipmap, LOD = log2(축소비)
 *   바이어스 없음, mip 체인은 2×2 평균 반올림)을 쓰고, 원본 크기면 제품 GPU 렌더를
 *   쓴다 — 그때 색 연산과 readback이 제품 렌더러와 같아야 재측정도 일치한다.
 *   자동 입력 축소와 소형 렌더 재현은 mobile/modules/render/color/autoInput.ts에
 *   있어 제품이 직접 호출할 수 있다. 원본에서 재지 않는다.
 * 후보 알고리즘은 측정 기록(color/harness/probe.ts)과 같고 이 probe의 값은 실측이다.
 * 기존 참조(manifest auto.baseline)는 sample.webBaseline으로 받아 실측과 분리해 기록한다.
 * ED-2 후보는 같은 입력에서 밝기·대비·채도·색온도를 재고 실제 적용값을 기록한다.
 * 룩은 RGTEST1(합성 축 혼합, Q/E1 승인 대기)만 쓴다.
 *
 * 파일 계약(output Directory 기준, id별 두 파일):
 * - <id>.render.png  — 최종 레시피의 풀 크기 렌더(비교기가 <id>.render.png로 읽는다)
 * - <id>.auto.json   — 실측값 전체(measured + applied + render + webBaseline)
 * drawAutoCase(sample, output)는 같은 실측값을 AutoCaseResult로 반환한다.
 */

import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import {
  AlphaType,
  ColorType,
  type SkImage,
} from "@shopify/react-native-skia";
import {
  AUTO_LONG_SIDE,
  autoColor,
  autoInputSize,
  bakeLevelsTablePlanes,
  COMBO_SMALL_LONG_SIDE,
  comboSmallRenderSize,
  grayworldSmallRgba,
  makeLutImageFromPacked,
  makeTableImages,
  renderColorPass,
  webDownscaleRgba,
  type AutoColorCandidate,
  type ColorParams,
  type ColorSliderValues,
} from "../modules/render/color";
import { inputFile, readImage, writePixels } from "./renderFiles";

export interface AutoRenderCase {
  id: string;
  /** detect-manifest.json의 사진 id다(juri-frontal | xiaolan-frontal). */
  photo: string;
  /** renderRoot 기준 사진 상대 경로다. */
  imagePath: string;
  auto: AutoColorCandidate;
  /** 케이스 자체 color 패치(결합 사례 r1-<photo>-combo의 brightness 20). */
  colorPatch?: Partial<ColorParams>;
  /** 룩 강도 0..100(RGTEST1). 있으면 lutPath·lutSha256도 필요하다. */
  lookStrength?: number;
  /** renderRoot 기준 RGBA8 계층 bin(lut/RGTEST1.rgba8.bin) 상대 경로다. */
  lutPath?: string;
  lutSha256?: string;
  /** 기존 참조(render-manifest.json auto.baseline). 실측과 분리된다. */
  webBaseline?: {
    temperature?: number;
    tint?: number;
    inBlack?: number;
    gamma?: number;
    inWhite?: number;
  };
}

export interface AutoCaseLevelsTable {
  inBlack: number;
  gamma: number;
  inWhite: number;
  outBlack: number;
  outWhite: number;
}

export interface AutoCaseMeasured {
  id: string;
  photo: string;
  /** 기존 참조(측정 기록 후보)라는 표시다. */
  candidateSource: "v1-web-measured-reference" | "ed2-four-slider";
  /** ED-2 후보가 사진에서 계산한 네 조절값. */
  fourSliderCandidate: ColorSliderValues | null;
  /** 엔진 levels 표 필드 순서(웹 levelsFrom 원문과 같다). */
  levelsFieldOrder: ["inBlack", "gamma", "inWhite", "outBlack", "outWhite"];
  autoInput: { longSide: number; width: number; height: number };
  levelsFrom512Input: {
    levels: AutoCaseLevelsTable;
    diag: { autoLo: number; autoHi: number; autoMed: number };
  } | null;
  grayworldFrom512Input: {
    color: { temperature: number; tint: number };
    diag: { meanR: number; meanG: number; meanB: number; usedFraction: number };
  } | null;
  comboLevelsFromRenderSmall: {
    levels: AutoCaseLevelsTable;
    diag: { comboLo: number; comboHi: number; comboMed: number };
    renderSmall: { longSide: number; width: number; height: number };
  } | null;
}

export interface AutoCaseResult extends AutoCaseMeasured {
  webBaseline: AutoRenderCase["webBaseline"];
  applied: { color: ColorParams; levelsRgb: AutoCaseLevelsTable | null };
  render: { width: number; height: number; pngBytes: number; elapsedMs: number };
}

interface Scaled {
  width: number;
  height: number;
}

/**
 * combo 소형 렌더 픽셀. 축소가 필요하면 모듈의 CPU trilinear 재현
 * (grayworldSmallRgba)을 쓰고, 원본 크기면 제품 GPU 렌더(renderColorPass)를 쓴다 —
 * 그때는 색 연산과 readback이 제품 렌더러와 같아야 재측정도 웹과 일치한다.
 */
function comboSmallPixels(
  source: SkImage,
  full: { rgba: Uint8Array; width: number; height: number },
  color: { temperature: number; tint: number },
  small: { width: number; height: number },
): Uint8Array {
  const cpu = grayworldSmallRgba(
    full,
    { temperature: color.temperature, tint: color.tint, exposure: 0, contrast: 0, brightness: 0, saturation: 0 },
    small.width,
    small.height,
  );
  if (cpu) return cpu;
  const tables = makeTableImages(bakeLevelsTablePlanes(null));
  if (!tables) throw new Error("항등 levels 표를 만들지 못했다");
  try {
    const rendered = renderColorPass({
      source,
      params: {
        temperature: color.temperature,
        tint: color.tint,
        exposure: 0,
        contrast: 0,
        brightness: 0,
        saturation: 0,
      },
      look: { lutMax: -1, strength: 0 },
      tables,
    });
    if (!rendered.pixels) throw new Error("grayworld 소형 렌더 실패: " + rendered.error);
    return rendered.pixels;
  } finally {
    tables.hi.dispose();
    tables.lo.dispose();
  }
}

function measureLevels(base: AutoCaseMeasured, size: Scaled, rgba: Uint8Array): AutoCaseMeasured {
  const r = autoColor({ rgba, width: size.width, height: size.height }, "levels");
  if (!r.levelsRgb) throw new Error("levels 후보 값이 없다");
  return {
    ...base,
    levelsFrom512Input: {
      levels: r.levelsRgb,
      diag: { autoLo: r.diag.autoLo, autoHi: r.diag.autoHi, autoMed: r.diag.autoMed },
    },
  };
}

function measureGrayworld(base: AutoCaseMeasured, size: Scaled, rgba: Uint8Array): AutoCaseMeasured {
  const r = autoColor({ rgba, width: size.width, height: size.height }, "grayworld");
  return {
    ...base,
    grayworldFrom512Input: {
      color: { temperature: r.color.temperature ?? 0, tint: r.color.tint ?? 0 },
      diag: {
        meanR: r.diag.meanR,
        meanG: r.diag.meanG,
        meanB: r.diag.meanB,
        usedFraction: r.diag.usedFraction,
      },
    },
  };
}

function measureCombo(
  base: AutoCaseMeasured,
  sample: AutoRenderCase,
  source: SkImage,
  full: { rgba: Uint8Array; width: number; height: number },
  size: Scaled,
  rgba: Uint8Array,
): AutoCaseMeasured {
  const gw = autoColor({ rgba, width: size.width, height: size.height }, "grayworld");
  const color = { temperature: gw.color.temperature ?? 0, tint: gw.color.tint ?? 0 };
  const small = comboSmallRenderSize(full.width, full.height);
  const smallRgba = comboSmallPixels(source, full, color, small);
  const combo = autoColor(
    { rgba, grayWorldRenderRgba: smallRgba, width: size.width, height: size.height },
    "combo",
  );
  if (!combo.levelsRgb) throw new Error("combo levels가 없다");
  return {
    ...measureGrayworld(base, size, rgba),
    comboLevelsFromRenderSmall: {
      levels: combo.levelsRgb,
      diag: { comboLo: combo.diag.autoLo, comboHi: combo.diag.autoHi, comboMed: combo.diag.autoMed },
      renderSmall: { longSide: COMBO_SMALL_LONG_SIDE, width: small.width, height: small.height },
    },
  };
}

/** 원본 전체를 RGBA_8888 Unpremul로 읽는다(CPU 순수 축소 입력). */
function fullPixels(source: SkImage): { rgba: Uint8Array; width: number; height: number } {
  const width = source.width();
  const height = source.height();
  const pixels = source.readPixels(0, 0, {
    width,
    height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  });
  if (!(pixels instanceof Uint8Array)) throw new Error("원본 픽셀을 읽지 못했다");
  return { rgba: pixels, width, height };
}

/** 512 축소본에서 후보 값을 직접 계산한다. combo는 소형 렌더에서 levels를 다시 잰다. */
function measureAuto(sample: AutoRenderCase, source: SkImage): AutoCaseMeasured {
  const full = fullPixels(source);
  const size = autoInputSize(full.width, full.height);
  const downscaled = webDownscaleRgba(full.rgba, full.width, full.height, size.width, size.height);
  const base: AutoCaseMeasured = {
    id: sample.id,
    photo: sample.photo,
    candidateSource: "v1-web-measured-reference",
    fourSliderCandidate: null,
    levelsFieldOrder: ["inBlack", "gamma", "inWhite", "outBlack", "outWhite"],
    autoInput: { longSide: AUTO_LONG_SIDE, width: size.width, height: size.height },
    levelsFrom512Input: null,
    grayworldFrom512Input: null,
    comboLevelsFromRenderSmall: null,
  };
  if (sample.auto === "fourSlider") {
    const result = autoColor({ ...size, rgba: downscaled.rgba }, "fourSlider");
    if (!result.sliders) throw new Error("네 조절값 측정 결과가 없습니다");
    return { ...base, candidateSource: "ed2-four-slider", fourSliderCandidate: result.sliders };
  }
  if (sample.auto === "levels") return measureLevels(base, size, downscaled.rgba);
  if (sample.auto === "grayworld") return measureGrayworld(base, size, downscaled.rgba);
  return measureCombo(base, sample, source, full, size, downscaled.rgba);
}

/** 실측값으로 최종 레시피를 만들어 풀 크기로 렌더한다. */
function renderAutoCase(
  sample: AutoRenderCase,
  source: SkImage,
  measured: AutoCaseMeasured,
): { pixels: Uint8Array; width: number; height: number; applied: AutoCaseResult["applied"] } {
  const color: ColorParams = {
    temperature: measured.grayworldFrom512Input?.color.temperature ?? 0,
    tint: measured.grayworldFrom512Input?.color.tint ?? 0,
    exposure: 0,
    contrast: 0,
    brightness: 0,
    saturation: 0,
    ...measured.fourSliderCandidate,
    ...sample.colorPatch,
  };
  const levelsRgb =
    sample.auto === "levels"
      ? measured.levelsFrom512Input?.levels ?? null
      : sample.auto === "combo"
        ? measured.comboLevelsFromRenderSmall?.levels ?? null
        : null;
  const tables = makeTableImages(bakeLevelsTablePlanes(levelsRgb));
  if (!tables) throw new Error("levels 표를 만들지 못했다");
  try {
    const look = { lutMax: -1, strength: 0 };
    let lut: SkImage | null = null;
    if (sample.lookStrength !== undefined) {
      lut = readLookImage(sample);
      look.lutMax = 63;
      look.strength = Math.min(100, Math.max(0, sample.lookStrength)) / 100;
    }
    try {
      const rendered = renderColorPass({ source, params: color, look, lut, tables });
      if (!rendered.pixels) throw new Error("렌더 실패: " + rendered.error);
      return {
        pixels: rendered.pixels,
        width: source.width(),
        height: source.height(),
        applied: { color, levelsRgb },
      };
    } finally {
      lut?.dispose();
    }
  } finally {
    tables.hi.dispose();
    tables.lo.dispose();
  }
}

/** RGTEST1 RGBA8 계층 bin을 읽고 sha256을 대조한다. */
function readLookImage(sample: AutoRenderCase): SkImage {
  if (!sample.lutPath) throw new Error("룩 강도가 있는 사례에는 lutPath가 필요하다");
  const bytes = inputFile(sample.lutPath).bytesSync();
  if (sample.lutSha256 && sha256(bytes) !== sample.lutSha256) {
    throw new Error("룩 LUT 불일치 (" + sample.id + ")");
  }
  const image = makeLutImageFromPacked(bytes);
  if (!image) throw new Error("룩 LUT 이미지를 만들지 못했다");
  return image;
}

function writeAutoResult(output: Directory, sample: AutoRenderCase, result: AutoCaseResult): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 사례 이름");
  const json = new File(output, sample.id + ".auto.json");
  json.writeSync(JSON.stringify(result));
}

/** 사례 하나를 계산·렌더하고 결과 두 파일을 쓴 뒤 실측값을 반환한다. */
export function drawAutoCase(sample: AutoRenderCase, output: Directory): AutoCaseResult {
  const started = performance.now();
  const source = readImage(sample.imagePath);
  try {
    const measured = measureAuto(sample, source);
    const rendered = renderAutoCase(sample, source, measured);
    const pngBytes = rendered.pixels.length;
    const result: AutoCaseResult = {
      ...measured,
      webBaseline: sample.webBaseline,
      applied: rendered.applied,
      render: {
        width: rendered.width,
        height: rendered.height,
        pngBytes,
        elapsedMs: performance.now() - started,
      },
    };
    writePixels(new File(output, sample.id + ".render.png"), rendered.pixels, rendered.width, rendered.height);
    writeAutoResult(output, sample, result);
    return result;
  } finally {
    source.dispose();
  }
}
