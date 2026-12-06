/**
 * Skia Vertices 메시 방식의 격자를 만든다(plan 8.2 V2 (가)). 꼭짓점을 맵 칸 중심에 두고
 * 가장자리 한 겹 바깥 꼭짓점을 더해 sourceUv와 같은 변위 연장을 적용한다.
 *
 * 네이티브 브리지가 인덱스를 uint16으로 받는다(cpp/api/JsiSkVertices.h의
 * std::vector<uint16_t> indices), 그래서 256×512 격자 한 장(132,612 꼭짓점)은 한 번에
 * 그릴 수 없다. 격자를 행 띠로 나눠 띠 하나의 꼭짓점 수와 지역 인덱스가 uint16 안에
 * 머물게 한다. 띠 경계 행은 이웃 띠가 같은 순서의 같은 계산으로 다시 만들므로 값이
 * 비트까지 같고, 띠가 그 행의 꼭짓점을 공유해 이음새가 생기지 않는다.
 */
import { sourceUvAt, type WarpMap } from "./sourceUv";

/** uint16 인덱스 상한. 띠 하나의 꼭짓점 수와 지역 인덱스 최댓값이 이 값을 넘지 않는다. */
export const MESH_MAX_VERTICES_PER_BAND = 65536;

export interface WarpMeshBand {
  positions: { x: number; y: number }[];
  textures: { x: number; y: number }[];
  indices: number[];
  /** 이 띠의 첫 꼭짓점 행(전체 격자 기준). */
  startRow: number;
  /** 이 띠의 꼭짓점 행 수. 마지막 행은 다음 띠의 첫 행과 같다. */
  rows: number;
}

export interface WarpMeshBands {
  bands: WarpMeshBand[];
  columns: number;
  rows: number;
  /** 띠 경계가 되는 전체 격자 행(첫 행 0 제외). */
  seamRows: number[];
}

export interface WarpMeshInput {
  map: WarpMap;
  outputWidth: number;
  outputHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  /** 맵 칸 하나당 메시 칸 수. 1은 맵 해상도와 같고 2 이상은 더 촘촘하다(측정으로 고른다). */
  subdiv?: number;
}

export function buildWarpMeshBands(
  input: WarpMeshInput,
  maxVerticesPerBand: number = MESH_MAX_VERTICES_PER_BAND
): WarpMeshBands {
  const subdiv = input.subdiv ?? 1;
  const columns = input.map.width * subdiv + 2;
  const rows = input.map.height * subdiv + 2;
  const maxRows = Math.floor(maxVerticesPerBand / columns);
  if (maxRows < 2) {
    throw new Error("띠 하나가 2행 미만이다: 맵 폭×subdiv를 줄여야 한다");
  }
  const bands: WarpMeshBand[] = [];
  const seamRows: number[] = [];
  let start = 0;
  while (start < rows - 1) {
    const bandRows = Math.min(maxRows, rows - start);
    bands.push(buildBand(input, subdiv, columns, start, bandRows));
    start += bandRows - 1;
    if (start < rows - 1) seamRows.push(start);
  }
  return { bands, columns, rows, seamRows };
}

/**
 * 꼭짓점 uv. 양 외곽 꼭짓점(0번, 마지막)은 고정한다: 0번은 첫 칸 중심에서 반 칸 바깥인
 * -0.5/mapW, 마지막은 출력 경계인 1.0이다. 일반식 ((i/subdiv - 0.5)/mapW)은 i=0에서
 * 같은 값을 주지만 i=마지막에서는 subdiv가 3 이상이면 1.0에 못 미쳐 오른쪽·아래
 * 가장자리가 비므로(main 실측 지적) 마지막은 항상 1.0으로 고정한다.
 */
function vertexUv(index: number, subdiv: number, cells: number, size: number): number {
  if (index === 0) return -0.5 / size;
  if (index === cells * subdiv + 1) return 1;
  return (index / subdiv - 0.5) / size;
}

/** 띠 하나를 만든다. 전체 격자 행 startRow부터 bandRows개의 꼭짓점 행을 담는다. */
function buildBand(
  input: WarpMeshInput,
  subdiv: number,
  columns: number,
  startRow: number,
  bandRows: number
): WarpMeshBand {
  const positions: { x: number; y: number }[] = [];
  const textures: { x: number; y: number }[] = [];
  for (let j = 0; j < bandRows; j += 1) {
    // 마지막 행만 전체 격자의 마지막(1.0 고정)이고, 나머지 행은 일반식이다.
    const isLastRow = startRow + j === input.map.height * subdiv + 1;
    const v = isLastRow
      ? 1
      : vertexUv(startRow + j, subdiv, input.map.height, input.map.height);
    const y = v * input.outputHeight;
    for (let i = 0; i < columns; i += 1) {
      const u = vertexUv(i, subdiv, input.map.width, input.map.width);
      const [su, sv] = sourceUvAt(input.map, u, v);
      positions.push({ x: u * input.outputWidth, y });
      textures.push({ x: su * input.sourceWidth, y: sv * input.sourceHeight });
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < bandRows - 1; j += 1) {
    for (let i = 0; i < columns - 1; i += 1) {
      const v00 = j * columns + i;
      const v10 = v00 + 1;
      const v01 = v00 + columns;
      const v11 = v01 + 1;
      indices.push(v00, v10, v11, v00, v11, v01);
    }
  }
  return { positions, textures, indices, startRow, rows: bandRows };
}

export interface MeshErrorStats {
  /** 메시 삼각형 보간과 sourceUv 쌍선형의 최대 차이(원본 정규 좌표). */
  maxUvError: number;
  /** maxUvError를 원본 화소로 환산한 값. */
  maxPixelError: number;
  samples: number;
}

/** 띠 경계 격자 행을 출력 화소 검증점으로 바꾼다(행의 왼쪽·중앙·오른쪽). */
export function seamProbePixels(
  bands: WarpMeshBands,
  map: WarpMap,
  subdiv: number,
  outWidth: number,
  outHeight: number
): { x: number; y: number }[] {
  const probes: { x: number; y: number }[] = [];
  for (const row of bands.seamRows) {
    const v = (row / subdiv - 0.5) / map.height;
    const y = Math.floor(v * outHeight - 0.5);
    const clamped = Math.max(0, Math.min(outHeight - 1, y));
    for (const fx of [0, 0.5, 1]) {
      probes.push({ x: Math.floor(fx * (outWidth - 1)), y: clamped });
    }
  }
  return probes;
}

function vertexGrid(cells: number, size: number, subdiv: number): number[] {
  const g: number[] = [];
  for (let i = 0; i < cells * subdiv + 2; i += 1) {
    g.push(vertexUv(i, subdiv, cells, size));
  }
  return g;
}

// 격자는 단조증가라 대략 위치에서 시작해 이웃을 확인하면 상수 시간이다.
function locateCell(value: number, g: number[]): number {
  const step = (g[g.length - 1] - g[0]) / (g.length - 1);
  let j = Math.min(Math.max(Math.floor((value - g[0]) / step), 0), g.length - 2);
  while (j > 0 && g[j] > value) j -= 1;
  while (j < g.length - 2 && g[j + 1] < value) j += 1;
  return j;
}

function sampleMeshUvError(
  map: WarpMap,
  uGrid: number[],
  vGrid: number[],
  u: number,
  v: number
): number {
  // uv가 속한 메시 칸과 칸 안 위치(0..1).
  const cellX = locateCell(u, uGrid);
  const cellY = locateCell(v, vGrid);
  const du = (u - uGrid[cellX]) / (uGrid[cellX + 1] - uGrid[cellX]);
  const dv = (v - vGrid[cellY]) / (vGrid[cellY + 1] - vGrid[cellY]);
  const u00 = uGrid[cellX];
  const v00 = vGrid[cellY];
  const step = uGrid[cellX + 1] - uGrid[cellX];
  const stepY = vGrid[cellY + 1] - vGrid[cellY];
  const [t00x, t00y] = sourceUvAt(map, u00, v00);
  const [t10x, t10y] = sourceUvAt(map, u00 + step, v00);
  const [t11x, t11y] = sourceUvAt(map, u00 + step, v00 + stepY);
  const [t01x, t01y] = sourceUvAt(map, u00, v00 + stepY);
  // 인덱스의 대각선은 v00-v11이라 du >= dv면 (v00,v10,v11) 삼각형이다.
  const inUpper = du >= dv;
  const [expectedU, expectedV] = sourceUvAt(map, u, v);
  const meshU = inUpper
    ? t00x + (t10x - t00x) * du + (t11x - t10x) * dv
    : t00x + (t01x - t00x) * dv + (t11x - t01x) * du;
  const meshV = inUpper
    ? t00y + (t10y - t00y) * du + (t11y - t10y) * dv
    : t00y + (t01y - t00y) * dv + (t11y - t01y) * du;
  return Math.max(Math.abs(meshU - expectedU), Math.abs(meshV - expectedV));
}

/**
 * 메시의 삼각형 선형 보간이 sourceUv 쌍선형에서 벗어나는 최대 오차를 잰다.
 * 격자 해상도 결정(plan 8.2 V2)의 첫 측정 도구다. 시드 고정 난수라 같은 입력이면 같다.
 */
export function measureMeshError(
  map: WarpMap,
  sourceWidth: number,
  sourceHeight: number,
  subdiv: number,
  samples: number
): MeshErrorStats {
  const uGrid = vertexGrid(map.width, map.width, subdiv);
  const vGrid = vertexGrid(map.height, map.height, subdiv);
  let seed = 0x2f6e2b1;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 0x80000000;
    return seed / 0x80000000;
  };
  let maxUvError = 0;
  for (let n = 0; n < samples; n += 1) {
    const u = random();
    const v = random();
    const error = sampleMeshUvError(map, uGrid, vGrid, u, v);
    if (error > maxUvError) maxUvError = error;
  }
  return {
    maxUvError,
    maxPixelError: Math.max(
      maxUvError * sourceWidth,
      maxUvError * sourceHeight
    ),
    samples,
  };
}
