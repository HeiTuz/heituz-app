const THRESHOLD = (() => {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, 0x3fd3333333333333n, false);
  return view.getFloat64(0, false);
})();

/** `fcvt d0, s0` at the two compares in 0x1024f3a04. */
const fcvt = (s0: number): number => Math.fround(s0);

/** ARM `fcmp` + `lt`: less than, or unordered. */
function lt(d0: number, threshold: number): boolean {
  if (Number.isNaN(d0) || Number.isNaN(threshold)) return true;
  return d0 < threshold;
}

/** ARM `fcmp` + `ge`: greater or equal, and ordered. */
function ge(d0: number, threshold: number): boolean {
  if (Number.isNaN(d0) || Number.isNaN(threshold)) return false;
  return d0 >= threshold;
}

export type LegGate1024f3a04 = {
  at338: number;
  at33c: number;
};

/**
 * Gates for the two addends at 0x1024f3a04.
 * d0 is fcvt of each argument. The threshold bits are 0x3fd3333333333333.
 * +0x338 is 0 on lt. +0x33c is 0 when ge is false.
 * term338 and term33c are the values those fcsel instructions keep.
 */
export function referenceLegGate1024f3a04(
  fcvt338: number,
  fcvt33c: number,
  term338: number,
  term33c: number,
): LegGate1024f3a04 {
  const d338 = fcvt(fcvt338);
  const d33c = fcvt(fcvt33c);
  return {
    at338: lt(d338, THRESHOLD) ? 0 : term338,
    at33c: ge(d33c, THRESHOLD) ? term33c : 0,
  };
}
