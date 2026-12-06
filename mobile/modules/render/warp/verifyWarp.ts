/**
 * 검증용 호출 API(plan 8.2 V2). 같은 실제 W 맵 하나로 세 항목을 잰다.
 * - 높이: round(원본 높이 × heightScale)와 실제 출력 높이의 일치.
 * - 경계: 가장자리 화소 위치에서 두 방식의 렌더가 기대 색(sourceUv + 쌍선형)과 일치하는지.
 * - 강한 얼굴: faceRect 안 맵 변위가 실제로 크고, 두 방식의 렌더 차이가 그 영역에서도
 *   같은 크기인지.
 * 렌더 기반 항목은 Skia 네이티브가 있는 앱(하니스)에서만 돈다. 순수 항목은
 * mesh.ts의 measureMeshError로 node에서도 잰다.
 */
import {
  AlphaType,
  ColorType,
} from "@shopify/react-native-skia";
import {
  renderWarpWithMesh,
  renderWarpWithSksl,
  type RenderInput,
  type RenderResult,
} from "./renderWarp";
import {
  expectedOutputHeight,
  sourceUvAt,
  type WarpMap,
} from "./sourceUv";
import {
  buildWarpMeshBands,
  MESH_MAX_VERTICES_PER_BAND,
  type WarpMeshBands,
  seamProbePixels,
} from "./mesh";

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Probe {
  x: number;
  y: number;
}

export interface VerifyWarpInput extends RenderInput {
  /** heightScale을 곱할 원본 사진 높이(높이 검증 기준). */
  originalHeight: number;
  /** 강한 얼굴 검증 영역(원본 정규 좌표). 없으면 강한 얼굴 항목을 건너뛴다. */
  faceRect?: NormalizedRect;
  /** 경계 화소 위치(출력 화소 좌표). 기본값은 네 모서리와 네 변 중앙, 중심이다. */
  probes?: Probe[];
  /** 기대 색 계산용 원본 픽셀(RGBA_8888 Unpremul). 없으면 source에서 읽는다. */
  sourcePixels?: Uint8Array | null;
}

export interface VerifyWarpResult {
  height: { expected: number; actual: number; ok: boolean };
  render: { sksl: RenderResult; mesh: RenderResult };
  boundary: {
    probes: number;
    expectedAvailable: boolean;
    maxDiffSksl: number | null;
    maxDiffMesh: number | null;
  };
  strongFace: {
    maxDisplacement: number;
    maxDisplacementPx: number;
    probes: number;
    maxDiffSksl: number | null;
    maxDiffMesh: number | null;
  } | null;
  /** 메시 행 띠의 이음새. 띠 경계 출력 행에서 두 방식과 기대값의 차이다. */
  seams: {
    bands: number;
    rows: number;
    probes: number;
    maxDiffSksl: number | null;
    maxDiffMesh: number | null;
  };
  meshVsSksl: { maxDiff: number | null };
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 기대 색: sourceUv 결과를 원본 픽셀에서 쌍선형으로 읽는다(GL Clamp·Linear와 같은 의미). */
function expectedColor(
  px: Uint8Array,
  width: number,
  height: number,
  su: number,
  sv: number
): [number, number, number] | null {
  const posX = clamp(su * width - 0.5, 0, width - 1);
  const posY = clamp(sv * height - 0.5, 0, height - 1);
  const loX = Math.floor(posX);
  const loY = Math.floor(posY);
  const hiX = Math.min(loX + 1, width - 1);
  const hiY = Math.min(loY + 1, height - 1);
  const fx = posX - loX;
  const fy = posY - loY;
  const at = (x: number, y: number, c: number) => px[(y * width + x) * 4 + c];
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const top = mix(at(loX, loY, c), at(hiX, loY, c), fx);
    const bottom = mix(at(loX, hiY, c), at(hiX, hiY, c), fx);
    out[c] = mix(top, bottom, fy);
  }
  return out;
}

function channelDiff(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number
): number {
  let max = 0;
  const cells = width * height;
  for (let i = 0; i < cells; i += 1) {
    for (let c = 0; c < 3; c += 1) {
      const diff = Math.abs(a[i * 4 + c] - b[i * 4 + c]);
      if (diff > max) max = diff;
    }
  }
  return max;
}

function probeDiff(
  rendered: RenderResult,
  expected: ((probe: Probe) => [number, number, number]) | null,
  probes: Probe[],
  outWidth: number
): number | null {
  if (rendered.pixels === null || expected === null) return null;
  let max = 0;
  for (const probe of probes) {
    const want = expected(probe);
    const i = (probe.y * outWidth + probe.x) * 4;
    for (let c = 0; c < 3; c += 1) {
      const diff = Math.abs(rendered.pixels[i + c] - want[c]);
      if (diff > max) max = diff;
    }
  }
  return max;
}

/** faceRect 안 맵 칸의 최대 변위(항등 맵에서 벗어난 크기). */
function maxFaceDisplacement(
  map: WarpMap,
  rect: NormalizedRect
): { maxDisplacement: number; cells: number } {
  let max = 0;
  let cells = 0;
  for (let my = 0; my < map.height; my += 1) {
    const v = (my + 0.5) / map.height;
    if (v < rect.y || v >= rect.y + rect.height) continue;
    for (let mx = 0; mx < map.width; mx += 1) {
      const u = (mx + 0.5) / map.width;
      if (u < rect.x || u >= rect.x + rect.width) continue;
      const i = (my * map.width + mx) * 2;
      const dx = map.data[i] - u;
      const dy = map.data[i + 1] - v;
      const disp = Math.hypot(dx, dy);
      if (disp > max) max = disp;
      cells += 1;
    }
  }
  return { maxDisplacement: max, cells };
}

export function defaultProbes(outWidth: number, outHeight: number): Probe[] {
  const mx = Math.floor((outWidth - 1) / 2);
  const my = Math.floor((outHeight - 1) / 2);
  return [
    { x: 0, y: 0 },
    { x: outWidth - 1, y: 0 },
    { x: 0, y: outHeight - 1 },
    { x: outWidth - 1, y: outHeight - 1 },
    { x: mx, y: 0 },
    { x: mx, y: outHeight - 1 },
    { x: 0, y: my },
    { x: outWidth - 1, y: my },
    { x: mx, y: my },
  ];
}

/** faceRect(정규 좌표)를 출력 화소 위치 검증점으로 바꾼다. */
export function faceProbePixels(
  rect: NormalizedRect,
  outWidth: number,
  outHeight: number
): Probe[] {
  const points = [
    [0.5, 0.5],
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  return points.map(([fx, fy]) => ({
    x: Math.floor((rect.x + rect.width * fx) * outWidth - 0.5),
    y: Math.floor((rect.y + rect.height * fy) * outHeight - 0.5),
  }));
}

/** 기대 색 함수: 검증 화소 위치에서 sourceUv + 원본 쌍선형 표본값. 원본 픽셀을 못 읽으면 null. */
function buildExpectAt(
  input: VerifyWarpInput
): ((probe: Probe) => [number, number, number]) | null {
  const sourcePixels =
    input.sourcePixels ??
    (input.source.readPixels(0, 0, {
      width: input.source.width(),
      height: input.source.height(),
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    }) as Uint8Array | null);
  if (sourcePixels === null) return null;
  return (probe: Probe) => {
    const u = (probe.x + 0.5) / input.outputWidth;
    const v = (probe.y + 0.5) / input.outputHeight;
    const [su, sv] = sourceUvAt(input.map, u, v);
    return (
      expectedColor(
        sourcePixels,
        input.source.width(),
        input.source.height(),
        su,
        sv
      ) ?? [0, 0, 0]
    );
  };
}

function buildBands(input: VerifyWarpInput): WarpMeshBands {
  return buildWarpMeshBands(
    {
      map: input.map,
      outputWidth: input.outputWidth,
      outputHeight: input.outputHeight,
      sourceWidth: input.source.width(),
      sourceHeight: input.source.height(),
      subdiv: 1,
    },
    MESH_MAX_VERTICES_PER_BAND
  );
}

function probeSets(
  input: VerifyWarpInput,
  bands: WarpMeshBands
): {
  probes: Probe[];
  seamProbes: Probe[];
  faceProbes: Probe[];
  expectAt: ((probe: Probe) => [number, number, number]) | null;
} {
  return {
    probes: input.probes ?? defaultProbes(input.outputWidth, input.outputHeight),
    seamProbes: seamProbePixels(bands, input.map, 1, input.outputWidth, input.outputHeight),
    faceProbes: input.faceRect
      ? faceProbePixels(input.faceRect, input.outputWidth, input.outputHeight)
      : [],
    expectAt: buildExpectAt(input),
  };
}

export function verifyWarpRender(input: VerifyWarpInput): VerifyWarpResult {
  const bands = buildBands(input);
  const sksl = renderWarpWithSksl(input);
  const mesh = renderWarpWithMesh(input);
  const expected = expectedOutputHeight(
    input.originalHeight,
    input.map.heightScale
  );
  const { probes, seamProbes, faceProbes, expectAt } = probeSets(input, bands);
  const face = input.faceRect
    ? buildStrongFace(input, sksl, mesh, faceProbes, expectAt)
    : null;
  return {
    height: { expected, actual: input.outputHeight, ok: expected === input.outputHeight },
    render: { sksl, mesh },
    boundary: {
      probes: probes.length,
      expectedAvailable: expectAt !== null,
      maxDiffSksl: probeDiff(sksl, expectAt, probes, input.outputWidth),
      maxDiffMesh: probeDiff(mesh, expectAt, probes, input.outputWidth),
    },
    strongFace: face,
    seams: {
      bands: bands.bands.length,
      rows: bands.seamRows.length,
      probes: seamProbes.length,
      maxDiffSksl: probeDiff(sksl, expectAt, seamProbes, input.outputWidth),
      maxDiffMesh: probeDiff(mesh, expectAt, seamProbes, input.outputWidth),
    },
    meshVsSksl: {
      maxDiff:
        sksl.pixels && mesh.pixels
          ? channelDiff(sksl.pixels, mesh.pixels, input.outputWidth, input.outputHeight)
          : null,
    },
  };
}

function buildStrongFace(
  input: VerifyWarpInput,
  sksl: RenderResult,
  mesh: RenderResult,
  probes: Probe[],
  expectAt: ((probe: Probe) => [number, number, number]) | null
): VerifyWarpResult["strongFace"] {
  if (!input.faceRect) return null;
  const { maxDisplacement, cells } = maxFaceDisplacement(input.map, input.faceRect);
  return {
    maxDisplacement,
    maxDisplacementPx: Math.max(
      maxDisplacement * input.source.width(),
      maxDisplacement * input.source.height()
    ),
    probes: cells > 0 ? probes.length : 0,
    maxDiffSksl: probeDiff(sksl, expectAt, probes, input.outputWidth),
    maxDiffMesh: probeDiff(mesh, expectAt, probes, input.outputWidth),
  };
}
