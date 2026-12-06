import type { Size } from "./detectTypes";

/** What an image file's header says about itself. `orientation` is the EXIF value (1-8) of a JPEG, when it has one. */
export interface ImageHeader extends Size {
  orientation?: number;
}

/** Enough for any PNG/WebP header and a JPEG whose metadata segments come before the frame header. */
export const HEADER_BYTES = 256 * 1024;

const positive = (width: number, height: number, orientation?: number): ImageHeader | null =>
  width > 0 && height > 0 ? (orientation === undefined ? { width, height } : { width, height, orientation }) : null;

/** The size an image has in the file, read from its first bytes without decoding. Null for other formats or a cut-short header. */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && ascii(bytes, 12, 16) === "IHDR") return positive(view.getUint32(16), view.getUint32(20));
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegHeader(bytes, view);
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return webpHeader(bytes, view);
  return null;
}

/** The size the decoder returns: a JPEG turned a quarter by its EXIF orientation (5-8) swaps width and height. */
export function orientedSize(header: ImageHeader): Size {
  return header.orientation !== undefined && header.orientation >= 5 ? { width: header.height, height: header.width } : { width: header.width, height: header.height };
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...bytes.subarray(from, to));
}

function jpegHeader(bytes: Uint8Array, view: DataView): ImageHeader | null {
  let orientation: number | undefined;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(offset + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return offset + 9 <= bytes.length ? positive(view.getUint16(offset + 7), view.getUint16(offset + 5), orientation) : null;
    }
    if (marker === 0xe1 && orientation === undefined) orientation = exifOrientation(bytes, view, offset + 4, offset + 2 + length);
    offset += 2 + length;
  }
  return null;
}

/** Tag 0x0112 of the first IFD in an APP1 "Exif" segment. Undefined when absent, malformed or outside the bytes read. */
function exifOrientation(bytes: Uint8Array, view: DataView, start: number, end: number): number | undefined {
  const limit = Math.min(end, bytes.length);
  if (limit - start < 14 || ascii(bytes, start, start + 6) !== "Exif\0\0") return undefined;
  const tiff = start + 6;
  const little = bytes[tiff] === 0x49;
  if (view.getUint16(tiff + 2, little) !== 0x2a) return undefined;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > limit) return undefined;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > limit) return undefined;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : undefined;
  }
  return undefined;
}

function webpHeader(bytes: Uint8Array, view: DataView): ImageHeader | null {
  const kind = ascii(bytes, 12, 16);
  if (kind === "VP8X") return positive(le24(view, 24) + 1, le24(view, 27) + 1);
  if (kind === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = view.getUint32(21, true);
    return positive((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (kind === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return positive(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  return null;
}

function le24(view: DataView, at: number): number {
  return view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
}
