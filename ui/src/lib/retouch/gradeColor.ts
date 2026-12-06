export type Rgb3 = [number, number, number];

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export const gradeLuma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function hsvToRgb(h: number, s: number, v: number, out: Rgb3): Rgb3 {
  const hh = (((h % 360) + 360) % 360) / 60;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const k = i % 6;
  out[0] = k === 0 || k === 5 ? v : k === 1 ? q : k === 2 || k === 3 ? p : t;
  out[1] = k === 0 ? t : k === 1 || k === 2 ? v : k === 3 ? q : p;
  out[2] = k === 0 || k === 1 ? p : k === 2 ? t : k === 3 || k === 4 ? v : q;
  return out;
}

export function rgbToHsl(r: number, g: number, b: number, out: Rgb3): Rgb3 {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  out[0] = h;
  out[1] = s;
  out[2] = l;
  return out;
}

export function hslToRgb(h: number, s: number, l: number, out: Rgb3): Rgb3 {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  hsvToRgb(h, 1, 1, out);
  const m = l - c / 2;
  out[0] = (out[0] * c) + m;
  out[1] = (out[1] * c) + m;
  out[2] = (out[2] * c) + m;
  return out;
}

export function rgbToHue(r: number, g: number, b: number): number {
  return rgbToHsl(r, g, b, [0, 0, 0])[0];
}

