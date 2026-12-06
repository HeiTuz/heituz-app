// OKLab (Ottosson 2020) for 8-bit sRGB, plus DeltaEok. Report-only metric next to CIEDE2000 (design 20261201 D-1, W7).
// DeltaEok is the Euclidean distance in OKLab scaled by 100 so its magnitude is comparable with DeltaE00 (L runs 0..1 in
// OKLab, so the unscaled distance is ~100x smaller). The conversion is the published matrices; no gamut clamp.

const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/**
 * sRGB 8-bit -> OKLab [L, a, b] (L in 0..1, white = [1, 0, 0]).
 * @returns {[number, number, number]}
 */
export function srgb8ToOklab(r, g, b) {
  const lr = SRGB_TO_LINEAR[r], lg = SRGB_TO_LINEAR[g], lb = SRGB_TO_LINEAR[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * DeltaEok of two OKLab triples: Euclidean distance x 100.
 * @param {[number, number, number]} lab1
 * @param {[number, number, number]} lab2
 */
export function deltaEok(lab1, lab2) {
  return 100 * Math.hypot(lab1[0] - lab2[0], lab1[1] - lab2[1], lab1[2] - lab2[2]);
}
