/**
 * 검증 가능한 사례(plan 8.2 V1). 프로브 기대값은 교차 대조로 엔진 원본
 * (ui/src/lib/retouch/colorMath.ts·filterLut.ts)과 비트까지 같음을 확인한 모듈의
 * CPU 기준(referencePixel)으로 뽑은 8비트 값이다. 렌더 출력과 프로브 기대값은
 * f32 연산·텍스처 양자화로 ±1 안에서 일치해야 한다. 전체 화소 비교는 하니스가
 * referencePixels와 실제 렌더 RGBA8을 비교기(scripts/retouch-golden/ciede2000.mjs)
 * 에 넘겨 ΔE00으로 판정한다.
 */

import type { AutoColorCandidate, AutoColorInput, LevelsParams } from "./autoColor";
import {
  colorParamsForSliders,
  type ColorParams,
  type ColorSliderValues,
} from "./colorParams";
import { LUT_SIZE, type ParsedCube } from "./lookLut";
import type { LookState } from "./sksl";

/** 룩 없음을 뜻하는 상태(lutMax 음수). */
export const NO_LOOK: LookState = { lutMax: -1, strength: 0 };

/** 케이스 합성 소스(16×12 그라디언트)의 sRGB 값. 소스 바이트는 round(v × 255)다. */
export const CASE_SOURCE = { width: 16, height: 12 };

export function caseSourceSrgb(x: number, y: number): [number, number, number] {
  return [x / 15, y / 11, (x * 3 + y * 5) / 120];
}

export function caseSourceRgba(): Uint8Array {
  const { width, height } = CASE_SOURCE;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const srgb = caseSourceSrgb(x, y);
      const o = (y * width + x) * 4;
      rgba[o] = Math.round(srgb[0] * 255);
      rgba[o + 1] = Math.round(srgb[1] * 255);
      rgba[o + 2] = Math.round(srgb[2] * 255);
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

/** 항등 .cube(64³, out = in). 룩 경로의 기준 표로 쓴다. */
export function identityCube64(): ParsedCube {
  const values = new Float32Array(LUT_SIZE ** 3 * 3);
  for (let b = 0; b < LUT_SIZE; b += 1) {
    for (let g = 0; g < LUT_SIZE; g += 1) {
      for (let r = 0; r < LUT_SIZE; r += 1) {
        const o = ((b * LUT_SIZE + g) * LUT_SIZE + r) * 3;
        values[o] = r / (LUT_SIZE - 1);
        values[o + 1] = g / (LUT_SIZE - 1);
        values[o + 2] = b / (LUT_SIZE - 1);
      }
    }
  }
  return { size: LUT_SIZE, values };
}

/** 감마 .cube(64³, out = in^gamma). 룩 표본 수학의 비선형 기준 표로 쓴다. */
export function gammaCube64(gamma: number): ParsedCube {
  const values = new Float32Array(LUT_SIZE ** 3 * 3);
  for (let b = 0; b < LUT_SIZE; b += 1) {
    for (let g = 0; g < LUT_SIZE; g += 1) {
      for (let r = 0; r < LUT_SIZE; r += 1) {
        const o = ((b * LUT_SIZE + g) * LUT_SIZE + r) * 3;
        values[o] = (r / (LUT_SIZE - 1)) ** gamma;
        values[o + 1] = (g / (LUT_SIZE - 1)) ** gamma;
        values[o + 2] = (b / (LUT_SIZE - 1)) ** gamma;
      }
    }
  }
  return { size: LUT_SIZE, values };
}

export interface ColorCase {
  id: string;
  params: ColorParams;
  look: LookState;
  cube?: ParsedCube;
  /**
   * levels 표(bakeLevelsTablePlanes로 베이크한다). 레시피 levels.rgb가 패치된
   * 자동 사례(레벨스·콤보)의 렌더가 이 표를 탄다. 없으면 표 단계를 끈다.
   */
  table?: LevelsParams;
  /** (x, y)는 케이스 소스 화소, expected는 8비트 기대값(RGB). */
  probes: { x: number; y: number; expected: [number, number, number] }[];
  /** 룩 없는 항등 사례. 렌더 출력이 소스 바이트와 같아야 한다. */
  byteExact?: boolean;
}

const sliders = (v: Partial<ColorSliderValues>): ColorSliderValues => ({
  ...{ brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
  ...v,
});

const probe = (x: number, y: number, expected: [number, number, number]) => ({ x, y, expected });

export const COLOR_CASES: ColorCase[] = [
  {
    id: "neutral-identity",
    params: colorParamsForSliders(sliders({})),
    look: NO_LOOK,
    probes: [],
    byteExact: true,
  },
  {
    id: "temp50",
    params: colorParamsForSliders(sliders({ temperature: 50 })),
    look: NO_LOOK,
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [136, 112, 80]),
      probe(15, 11, [255, 248, 177]),
    ],
  },
  {
    id: "sat100",
    params: colorParamsForSliders(sliders({ saturation: 100 })),
    look: NO_LOOK,
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [123, 117, 80]),
      probe(15, 11, [255, 255, 173]),
    ],
  },
  {
    id: "contrast100-brightness50",
    params: colorParamsForSliders(sliders({ contrast: 100, brightness: 50 })),
    look: NO_LOOK,
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [141, 133, 90]),
      probe(15, 11, [255, 255, 253]),
    ],
  },
  {
    id: "all40",
    params: colorParamsForSliders(sliders({ temperature: 40, contrast: 40, brightness: -40, saturation: 40 })),
    look: NO_LOOK,
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [115, 74, 21]),
      probe(15, 11, [255, 255, 165]),
    ],
  },
  {
    id: "look-identity-lut",
    params: colorParamsForSliders(sliders({})),
    look: { lutMax: LUT_SIZE - 1, strength: 1 },
    cube: identityCube64(),
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [119, 116, 98]),
      probe(15, 11, [255, 255, 213]),
    ],
  },
  {
    id: "look-gamma07",
    params: colorParamsForSliders(sliders({})),
    look: { lutMax: LUT_SIZE - 1, strength: 1 },
    cube: gammaCube64(0.7),
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [150, 147, 131]),
      probe(15, 11, [255, 255, 224]),
    ],
  },
  {
    id: "look-gamma07-half",
    params: colorParamsForSliders(sliders({})),
    look: { lutMax: LUT_SIZE - 1, strength: 0.5 },
    cube: gammaCube64(0.7),
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [134, 131, 114]),
      probe(15, 11, [255, 255, 219]),
    ],
  },
  {
    id: "tables-levels-ramp",
    params: colorParamsForSliders(sliders({})),
    look: NO_LOOK,
    table: {
      inBlack: 0,
      gamma: 1.0995356735509143,
      inWhite: 0.9411764705882353,
      outBlack: 0,
      outWhite: 1,
    },
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [135, 132, 113]),
      probe(15, 11, [255, 255, 228]),
    ],
  },
  {
    id: "tables-look-gamma07",
    params: colorParamsForSliders(sliders({})),
    look: { lutMax: LUT_SIZE - 1, strength: 1 },
    cube: gammaCube64(0.7),
    table: {
      inBlack: 0,
      gamma: 1.0995356735509143,
      inWhite: 0.9411764705882353,
      outBlack: 0,
      outWhite: 1,
    },
    probes: [
      probe(0, 0, [0, 0, 0]),
      probe(7, 5, [166, 163, 147]),
      probe(15, 11, [255, 255, 240]),
    ],
  },
];

export interface AutoColorCase {
  id: string;
  input: AutoColorInput;
  /** 후보는 명시적이다(Q38 전). 기본값 상수는 없다. */
  candidate: AutoColorCandidate;
  color?: Partial<ColorParams>;
  levelsRgb?: LevelsParams;
}

const solidRed4x4 = (): Uint8Array => {
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255;
    rgba[i + 3] = 255;
  }
  return rgba;
};

const ramp16x4 = (): Uint8Array => {
  const rgba = new Uint8Array(16 * 4 * 4);
  for (let x = 0; x < 16; x += 1) {
    for (let y = 0; y < 4; y += 1) {
      const o = (y * 16 + x) * 4;
      rgba[o] = x * 16;
      rgba[o + 1] = x * 16;
      rgba[o + 2] = x * 16;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
};

export const AUTO_COLOR_CASES: AutoColorCase[] = [
  {
    id: "auto-red-grayworld",
    input: { rgba: solidRed4x4(), width: 4, height: 4 },
    candidate: "grayworld",
    color: { temperature: -100, tint: -100 },
  },
  {
    id: "auto-red-levels",
    input: { rgba: solidRed4x4(), width: 4, height: 4 },
    candidate: "levels",
    levelsRgb: {
      inBlack: 0.21176470588235294,
      gamma: 1.8,
      inWhite: 0.22176470588235295,
      outBlack: 0,
      outWhite: 1,
    },
  },
  {
    id: "auto-ramp-levels",
    input: { rgba: ramp16x4(), width: 16, height: 4 },
    candidate: "levels",
    levelsRgb: {
      inBlack: 0,
      gamma: 1.0995356735509143,
      inWhite: 0.9411764705882353,
      outBlack: 0,
      outWhite: 1,
    },
  },
  {
    id: "auto-gradient-combo",
    input: {
      rgba: caseSourceRgba(),
      grayWorldRenderRgba: caseSourceRgba(),
      width: CASE_SOURCE.width,
      height: CASE_SOURCE.height,
    },
    candidate: "combo",
    color: { temperature: -41.60168745629648, tint: 72.84976329812766 },
    levelsRgb: {
      inBlack: 0,
      gamma: 1.0114956388378296,
      inWhite: 0.9882352941176471,
      outBlack: 0,
      outWhite: 1,
    },
  },
];
