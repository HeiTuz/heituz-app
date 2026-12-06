import { open } from "node:fs/promises";
import { parsePngInfo } from "./pngInfo.js";

/**
 * The pixel size an image file really has, read from its header bytes (PNG, JPEG, WebP). Nothing is decoded and no
 * resizing happens; the answer is what the file says about itself, not what was asked of a provider.
 */
export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** Enough for a PNG/WebP header and for a JPEG whose metadata segments come before the frame header. */
const HEAD_BYTES = 128 * 1024;

const valid = (width: number, height: number): ImageDimensions | null =>
  Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null;

function jpegDimensions(buf: Buffer): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const isFrameHeader = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrameHeader) return offset + 9 <= buf.length ? valid(buf.readUInt16BE(offset + 7), buf.readUInt16BE(offset + 5)) : null;
    offset += 2 + buf.readUInt16BE(offset + 2);
  }
  return null;
}

function webpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30) return null;
  const kind = buf.toString("ascii", 12, 16);
  if (kind === "VP8X") return valid(buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1);
  if (kind === "VP8L") {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    return valid((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (kind === "VP8 ") {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return valid(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
  }
  return null;
}

/** Null when the bytes are not a PNG, JPEG or WebP, or when the header is cut short. */
export function readImageDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length >= 33 && buf.readUInt32BE(0) === 0x89504e47) {
    const info = parsePngInfo(buf);
    return info.width !== undefined && info.height !== undefined ? valid(info.width, info.height) : null;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return jpegDimensions(buf);
  if (buf.length >= 16 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return webpDimensions(buf);
  return null;
}

/** The same, from the head of a file on disk. Null when the file cannot be read (a boundary: the caller shows nothing). */
export async function readImageDimensionsFromFile(path: string): Promise<ImageDimensions | null> {
  let handle;
  try {
    handle = await open(path, "r");
    const head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0);
    return readImageDimensions(head.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
