const RANK = 6;
const PIVOT_RATIO = 1e-11;

export type Vec6 = readonly [number, number, number, number, number, number];

export function zeros6(): number[] {
  return [0, 0, 0, 0, 0, 0];
}

export function zeros36(): number[] {
  return new Array<number>(RANK * RANK).fill(0);
}

export function addDamping(matrix: readonly number[], lambda: number): number[] {
  const damped = matrix.slice();
  for (let index = 0; index < RANK; index += 1) {
    const diagonal = damped[index * RANK + index] ?? 0;
    damped[index * RANK + index] = diagonal + lambda * Math.max(diagonal, 1e-6);
  }
  return damped;
}

export function accumulateNormal(
  matrix: number[],
  rhs: number[],
  jacobianU: readonly number[],
  jacobianV: readonly number[],
  residualU: number,
  residualV: number,
  weight: number,
): void {
  addWeightedRow(matrix, rhs, jacobianU, residualU, weight);
  addWeightedRow(matrix, rhs, jacobianV, residualV, weight);
}

function addWeightedRow(
  matrix: number[],
  rhs: number[],
  jacobian: readonly number[],
  residual: number,
  weight: number,
): void {
  for (let row = 0; row < RANK; row += 1) {
    const scaled = weight * (jacobian[row] ?? 0);
    rhs[row] = (rhs[row] ?? 0) + scaled * residual;
    for (let col = row; col < RANK; col += 1) {
      const value = scaled * (jacobian[col] ?? 0);
      matrix[row * RANK + col] = (matrix[row * RANK + col] ?? 0) + value;
      if (col !== row) matrix[col * RANK + row] = (matrix[col * RANK + row] ?? 0) + value;
    }
  }
}

export function solveLeastSquares6(matrix: readonly number[], rhs: readonly number[]): Vec6 | null {
  if (matrix.length !== RANK * RANK || rhs.length !== RANK) return null;
  const working = matrix.slice();
  const target = rhs.slice();
  let scale = 0;
  for (let col = 0; col < RANK; col += 1) {
    const pivotRow = pivotIndex(working, col);
    const pivotAbs = Math.abs(working[pivotRow * RANK + col] ?? 0);
    scale = Math.max(scale, pivotAbs);
    if (pivotAbs <= PIVOT_RATIO * Math.max(1, scale)) return null;
    swapRows(working, target, pivotRow, col);
    eliminateBelow(working, target, col);
  }
  return backSubstitute(working, target);
}

function pivotIndex(matrix: readonly number[], col: number): number {
  let pivotRow = col;
  let pivotAbs = Math.abs(matrix[col * RANK + col] ?? 0);
  for (let row = col + 1; row < RANK; row += 1) {
    const value = Math.abs(matrix[row * RANK + col] ?? 0);
    if (value > pivotAbs) {
      pivotAbs = value;
      pivotRow = row;
    }
  }
  return pivotRow;
}

function swapRows(matrix: number[], rhs: number[], left: number, right: number): void {
  if (left === right) return;
  for (let col = 0; col < RANK; col += 1) {
    const leftIndex = left * RANK + col;
    const rightIndex = right * RANK + col;
    const swap = matrix[leftIndex] ?? 0;
    matrix[leftIndex] = matrix[rightIndex] ?? 0;
    matrix[rightIndex] = swap;
  }
  const swapRhs = rhs[left] ?? 0;
  rhs[left] = rhs[right] ?? 0;
  rhs[right] = swapRhs;
}

function eliminateBelow(matrix: number[], rhs: number[], col: number): void {
  const pivot = matrix[col * RANK + col] ?? 0;
  for (let row = col + 1; row < RANK; row += 1) {
    const factor = (matrix[row * RANK + col] ?? 0) / pivot;
    matrix[row * RANK + col] = 0;
    for (let next = col + 1; next < RANK; next += 1) {
      const rowIndex = row * RANK + next;
      matrix[rowIndex] = (matrix[rowIndex] ?? 0) - factor * (matrix[col * RANK + next] ?? 0);
    }
    rhs[row] = (rhs[row] ?? 0) - factor * (rhs[col] ?? 0);
  }
}

function backSubstitute(matrix: readonly number[], rhs: readonly number[]): Vec6 | null {
  const solved = [0, 0, 0, 0, 0, 0];
  for (let row = RANK - 1; row >= 0; row -= 1) {
    let sum = rhs[row] ?? 0;
    for (let col = row + 1; col < RANK; col += 1) sum -= (matrix[row * RANK + col] ?? 0) * (solved[col] ?? 0);
    const pivot = matrix[row * RANK + row] ?? 0;
    if (Math.abs(pivot) <= 1e-14) return null;
    solved[row] = sum / pivot;
  }
  return [solved[0] ?? 0, solved[1] ?? 0, solved[2] ?? 0, solved[3] ?? 0, solved[4] ?? 0, solved[5] ?? 0];
}

export function add6(left: Vec6, right: Vec6): Vec6 {
  return [
    left[0] + right[0],
    left[1] + right[1],
    left[2] + right[2],
    left[3] + right[3],
    left[4] + right[4],
    left[5] + right[5],
  ];
}

export function negate6(values: readonly number[]): number[] {
  return [
    -(values[0] ?? 0),
    -(values[1] ?? 0),
    -(values[2] ?? 0),
    -(values[3] ?? 0),
    -(values[4] ?? 0),
    -(values[5] ?? 0),
  ];
}

export function bump6(pose: Vec6, index: number, step: number): Vec6 {
  const next: [number, number, number, number, number, number] = [
    pose[0], pose[1], pose[2], pose[3], pose[4], pose[5],
  ];
  next[index] += step;
  return next;
}
