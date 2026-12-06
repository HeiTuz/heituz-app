import { applyFilterLut, type Rgb } from "./filterLut";

export interface FilterSelection {
  id: string | null;
  strength: number;
  rgba: string | null;
}

export const DEFAULT_FILTER: FilterSelection = { id: null, strength: 100, rgba: null };
export const FILTER_IDS = [...Array.from({ length: 35 }, (_, i) => i + 1), 44, 45, 48, 50, 54, 55, 56, 60, 62, 63, 64, 66, 68, 69]
  .map((n) => `FT${String(n).padStart(8, "0")}`);
const BYTE_LENGTH = 64 ** 3 * 4;
const BASE64_LENGTH = Math.ceil(BYTE_LENGTH / 3) * 4;

export function encodeFilter(bytes: Uint8Array): string {
  let value = "";
  for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value);
}

export function decodeFilter(filter: FilterSelection): Uint8Array | null {
  if (!filter.id || !filter.rgba) return null;
  return Uint8Array.from(atob(filter.rgba), (c) => c.charCodeAt(0));
}

export function normalizeFilter(raw: unknown): FilterSelection {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_FILTER };
  if (!("id" in raw) || typeof raw.id !== "string" || !("rgba" in raw) || typeof raw.rgba !== "string") return { ...DEFAULT_FILTER };
  if (raw.rgba.length !== BASE64_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw.rgba) || atob(raw.rgba).length !== BYTE_LENGTH) return { ...DEFAULT_FILTER };
  const strength = "strength" in raw && typeof raw.strength === "number" && Number.isFinite(raw.strength) ? Math.min(100, Math.max(0, raw.strength)) : 100;
  return { id: raw.id, rgba: raw.rgba, strength };
}

export function filterActive(filter: FilterSelection): boolean {
  return filter.id !== null && filter.rgba !== null && filter.strength > 0;
}

export function filterPixel(color: Rgb, filter: FilterSelection): Rgb {
  const rgba = filterActive(filter) ? decodeFilter(filter) : null;
  return rgba ? applyFilterLut(rgba, color, filter.strength) : color;
}
