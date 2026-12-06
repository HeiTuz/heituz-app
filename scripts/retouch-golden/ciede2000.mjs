// CIEDE2000 colour difference (CIE 142-2001, the Sharma, Wu and Dalal 2005 worked-example formulation). Neither the
// repository nor the pinned @shopify/react-native-skia 2.14.0 tree contains a DeltaE00 implementation (skcms has no
// ciede2000; searched 2026-11-26), so this is a fresh port of the published reference algorithm. The sRGB -> CIELAB
// conversion is the D65 conversion scripts/measure-reference-tone.mjs already uses. tests/retouch-golden-render-compare.test.ts
// checks both against the published reference pairs.

const DEG = Math.PI / 180;
const POW7 = 25 ** 7; // the normaliser of the G term and of RC, 25^7 = 6,103,515,625.

/** h' in degrees on [0, 360); a zero-chroma face has h' = 0 (Sharma et al. equation 5). */
function hueAngle(b, aPrime) {
  if (aPrime === 0 && b === 0) return 0;
  const angle = Math.atan2(b, aPrime) / DEG;
  return angle < 0 ? angle + 360 : angle;
}

/** Delta-h' per equation 6: zero-chroma faces have no hue difference; the branches wrap around 360. */
function hueDifference(h1p, h2p) {
  const diff = h2p - h1p;
  return Math.abs(diff) <= 180 ? diff : diff > 180 ? diff - 360 : diff + 360;
}

/** Mean h' per equation 7: a zero-chroma face keeps the plain sum; the branches wrap around 360. */
function hueMean(h1p, h2p, c1p, c2p) {
  if (c1p === 0 || c2p === 0) return h1p + h2p;
  const sum = h1p + h2p;
  if (Math.abs(h1p - h2p) <= 180) return sum / 2;
  return sum < 360 ? (sum + 360) / 2 : (sum - 360) / 2;
}

/** DeltaE00 of two CIELAB triples (L*, a*, b*). */
export function deltaE00([l1, a1, b1], [l2, a2, b2]) {
  const c1 = Math.hypot(a1, b1), c2 = Math.hypot(a2, b2);
  const cBar = (c1 + c2) / 2, cBar7 = cBar ** 7;
  const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + POW7)));
  const c1p = Math.hypot((1 + g) * a1, b1), c2p = Math.hypot((1 + g) * a2, b2);
  const h1p = hueAngle(b1, (1 + g) * a1), h2p = hueAngle(b2, (1 + g) * a2);
  const dL = l2 - l1, dC = c2p - c1p;
  const dhp = c1p === 0 || c2p === 0 ? 0 : hueDifference(h1p, h2p);
  const dH = 2 * Math.sqrt(c1p * c2p) * Math.sin(dhp * DEG / 2);
  const lBar = (l1 + l2) / 2, cBarP = (c1p + c2p) / 2, cBarP7 = cBarP ** 7;
  const hBar = hueMean(h1p, h2p, c1p, c2p);
  const t = 1 - 0.17 * Math.cos((hBar - 30) * DEG) + 0.24 * Math.cos(2 * hBar * DEG)
    + 0.32 * Math.cos((3 * hBar + 6) * DEG) - 0.20 * Math.cos((4 * hBar - 63) * DEG);
  const sl = 1 + 0.015 * (lBar - 50) ** 2 / Math.sqrt(20 + (lBar - 50) ** 2);
  const sc = 1 + 0.045 * cBarP, sh = 1 + 0.015 * cBarP * t;
  const dTheta = 30 * Math.exp(-(((hBar - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(cBarP7 / (cBarP7 + POW7));
  const rt = -Math.sin(2 * dTheta * DEG) * rc;
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh));
}

/** sRGB (0..255) to CIELAB, D65. */
export function srgbToLab(r, g, b) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** DeltaE00 between the sRGB bytes at index i of two same-layout RGB buffers. */
export function deltaE00Srgb(base, cand, i) {
  return deltaE00(srgbToLab(base[i], base[i + 1], base[i + 2]), srgbToLab(cand[i], cand[i + 1], cand[i + 2]));
}
