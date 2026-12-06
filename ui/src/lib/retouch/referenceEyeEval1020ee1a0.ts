export type EyeEval1020ee1a0 = {
  knots: readonly number[];
  at18: readonly number[];
  at30: readonly number[];
  at48: readonly number[];
  at60: readonly number[];
  at78: number;
};

export function eyeEval1020ee1a0(key: number, table: EyeEval1020ee1a0): number {
  const count = table.knots.length;
  if (count === 0) throw new Error("0x1020ee1a0 indexes knot 0");
  let base = 0;
  let span = count;
  while (span !== 0) {
    const mid = span >>> 1;
    const right = span - mid - 1;
    if (table.knots[base + mid] > key) span = mid;
    else {
      base += mid + 1;
      span = right;
    }
  }
  let index = base;
  if (index < 2) index = 1;
  index -= 1;
  const delta = key - table.knots[index];
  if (table.knots[0] <= key) {
    const last = count - 1;
    if (key <= table.knots[last]) {
      const cubic = table.at48[index] + delta * table.at60[index];
      return table.at18[index] + delta * (table.at30[index] + delta * cubic);
    }
    return table.at18[last] + delta * (table.at30[last] + delta * table.at48[last]);
  }
  return table.at18[0] + delta * (table.at30[0] + delta * table.at78);
}
