// Compares two warp maps ({ data: Float32Array(width*height*2), width, height, heightScale, faceRelax? }); every number must be finite.
// mode "bit" (default): every cell, heightScale and faceRelax must match bit for bit.
// mode "tolerance": the approved exception; |difference| <= tolerance (default 1e-6) and the 0.3 fold judgement must agree.
export const FOLD_LIMIT = 0.3;
export const DEFAULT_TOLERANCE = 1e-6;

// Central difference over the interior cells; the same definition as scripts/reference-parity/stability.mjs and face/foldGuard.ts.
export function jacobianStats({ data, width, height }) {
  const at = (x, y, axis) => data[(y * width + x) * 2 + axis];
  let lowest = Infinity, foldCells = 0;
  for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
    const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * width / 2, xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * height / 2;
    const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * width / 2, yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * height / 2;
    const determinant = xx * yy - xy * yx;
    if (determinant < lowest) lowest = determinant;
    if (determinant <= FOLD_LIMIT) foldCells += 1;
  }
  return { minJacobian: lowest, foldCells };
}

const bitsOf = (value) => { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value); return view.getUint32(0); };

function compareRelax(a = {}, b = {}, exact, tolerance) {
  let maxDiff = 0, keysMatch = true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!(key in a) || !(key in b)) { keysMatch = false; continue; }
    maxDiff = Math.max(maxDiff, Math.abs(a[key] - b[key]));
    if (exact && !Object.is(a[key], b[key])) keysMatch = false;
  }
  return { ok: keysMatch && (exact || maxDiff <= tolerance), maxDiff };
}

export function compareWarp(expected, actual, { mode = "bit", tolerance = DEFAULT_TOLERANCE } = {}) {
  if (mode !== "bit" && mode !== "tolerance") throw new Error(`unknown mode ${mode}`);
  const exact = mode === "bit";
  const report = { ok: false, mode, reasons: [], differentCells: 0, firstDifferent: null, maxAbsDiff: 0, minJacobianDiff: null, foldJudgementMatch: null, heightScaleDiff: 0, faceRelaxMaxDiff: 0 };
  const fail = (reason) => { report.reasons.push(reason); return report; };
  for (const [name, map] of [["expected", expected], ["actual", actual]]) {
    if (map.data.length !== map.width * map.height * 2) return fail(`${name} data length ${map.data.length} does not match ${map.width}x${map.height}x2`);
  }
  if (expected.width !== actual.width || expected.height !== actual.height) return fail(`size ${expected.width}x${expected.height} vs ${actual.width}x${actual.height}`);
  for (const [name, map] of [["expected", expected], ["actual", actual]]) {
    if (!Number.isFinite(map.heightScale)) return fail(`${name} heightScale ${map.heightScale} is not a finite number`);
    if (!Object.values(map.faceRelax ?? {}).every(Number.isFinite)) return fail(`${name} faceRelax has a non-finite value`);
  }
  const width = expected.width;
  for (let i = 0; i < expected.data.length; i += 1) {
    const a = expected.data[i], b = actual.data[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return fail(`non-finite value at index ${i} (${a} vs ${b})`);
    const diff = Math.abs(a - b);
    if (diff > report.maxAbsDiff) report.maxAbsDiff = diff;
    if (exact ? bitsOf(a) !== bitsOf(b) : diff > tolerance) {
      report.differentCells += 1;
      report.firstDifferent ??= { index: i, cell: Math.floor(i / 2), x: Math.floor(i / 2) % width, y: Math.floor(i / 2 / width), axis: i % 2, expected: a, actual: b };
    }
  }
  const ja = jacobianStats(expected), jb = jacobianStats(actual);
  report.minJacobianDiff = Math.abs(ja.minJacobian - jb.minJacobian);
  report.foldJudgementMatch = (ja.minJacobian > FOLD_LIMIT) === (jb.minJacobian > FOLD_LIMIT) && ja.foldCells === jb.foldCells;
  report.heightScaleDiff = Math.abs(expected.heightScale - actual.heightScale);
  const relax = compareRelax(expected.faceRelax, actual.faceRelax, exact, tolerance);
  report.faceRelaxMaxDiff = relax.maxDiff;
  if (report.differentCells) report.reasons.push(`${report.differentCells} cells differ`);
  if (!report.foldJudgementMatch) report.reasons.push(`0.3 fold judgement differs (min ${ja.minJacobian} vs ${jb.minJacobian}, cells ${ja.foldCells} vs ${jb.foldCells})`);
  if (exact ? report.heightScaleDiff !== 0 : report.heightScaleDiff > tolerance) report.reasons.push(`heightScale differs by ${report.heightScaleDiff}`);
  if (!relax.ok) report.reasons.push("faceRelax differs");
  report.ok = report.reasons.length === 0;
  return report;
}
