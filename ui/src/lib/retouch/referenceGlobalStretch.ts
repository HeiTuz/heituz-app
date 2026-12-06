export type GlobalStretchUniforms = {
  orgMin: number;
  orgMax: number;
  resMin: number;
  resMax: number;
  factor: number;
  orgScaleFactor: number;
  moreRef: number;
  orgRefRatio: number;
};

export function globalStretchFactor(t: number): number {
  return (t * t - 1) * t;
}

function refs(u: GlobalStretchUniforms): { refLess: number; refMore: number } {
  const orgSpan = u.orgMax - u.orgMin;
  if (orgSpan === 0 || u.orgMin === 0 || u.orgMax === 1 || u.factor === 0 || u.moreRef === 0) {
    throw new Error("global stretch uniform is degenerate");
  }
  const lenInv = (u.resMax - u.resMin) / orgSpan;
  const startInv = u.resMin / u.orgMin;
  const endInv = (1 - u.resMax) / (1 - u.orgMax);
  const more = endInv - lenInv - u.orgScaleFactor * (lenInv - startInv);
  const less = lenInv - startInv - u.orgRefRatio * more;
  return { refLess: (u.factor * 0.5) * less / u.orgMax, refMore: more / u.moreRef };
}

export function globalStretchRes(x: number, u: GlobalStretchUniforms): number {
  const { refLess, refMore } = refs(u);
  let res: number;
  if (x < u.orgMin) {
    const t = x / u.orgMin;
    res = t * u.resMin + (u.orgMin * u.orgMin / u.factor) * globalStretchFactor(t) * refLess;
  } else if (x > u.orgMax) {
    const tail = 1 - u.orgMax;
    const t = (x - u.orgMax) / tail;
    res = (1 - t) * u.resMax + t + (tail * tail / u.factor) * globalStretchFactor(1 - t) * refMore;
  } else {
    const span = u.orgMax - u.orgMin;
    const t = (x - u.orgMin) / span;
    res = (1 - t) * u.resMin + t * u.resMax
      + (span * span / u.factor) * (globalStretchFactor(1 - t) * refLess + globalStretchFactor(t) * refMore);
  }
  return Math.min(1, Math.max(0, res));
}

export function globalStretchOffset(x: number, u: GlobalStretchUniforms, mask: number): number {
  return (globalStretchRes(x, u) - x) * mask;
}
