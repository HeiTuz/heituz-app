// Lossless XMP injection into PNG/JPEG/WebP container bytes.
// Compressed image data and unrelated metadata are copied byte-for-byte;
// returns null (never throws) when the container structure is unsupported.

const XMP_PNG_KEYWORD = "XML:com.adobe.xmp";
const XMP_JPEG_NAMESPACE = "http://ns.adobe.com/xap/1.0/\0";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type LosslessXmpFormat = "png" | "jpeg" | "webp";

// Small CRC32 (zlib/crc32 equivalent) so this module has no dependency concerns.
const CRC_TABLE = (() => {
  const table = new Array<number>(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function latin1(buf: Buffer, start: number, end: number) {
  return buf.subarray(start, end).toString("latin1");
}

// --- PNG -------------------------------------------------------------------

interface PngChunk {
  type: string;
  data: Buffer;
  /** The chunk exactly as it is in the file (length, type, data, crc). */
  raw: Buffer;
}

function parsePngChunks(buffer: Buffer): PngChunk[] | null {
  if (buffer.length < 12 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunks: PngChunk[] = [];
  let pos = 8;
  while (pos + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(pos);
    if (len > 0x7fffffff) return null;
    const type = latin1(buffer, pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > buffer.length) return null; // truncated chunk
    chunks.push({ type, data: buffer.subarray(dataStart, dataEnd), raw: buffer.subarray(pos, chunkEnd) });
    pos = chunkEnd;
    if (type === "IEND") break;
  }
  const last = chunks[chunks.length - 1];
  if (!last || last.type !== "IEND" || pos !== buffer.length) return null;
  return chunks;
}

function pngKeywordOf(data: Buffer): string | null {
  const end = data.indexOf(0x00);
  if (end < 0) return null;
  return data.subarray(0, end).toString("latin1");
}

function pngChunkToBuffer(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function injectPng(buffer: Buffer, xmp: string): Buffer | null {
  const chunks = parsePngChunks(buffer);
  if (!chunks) return null;

  // Drop existing XMP text chunks (iTXt/tEXt/zTXt with the XMP keyword); every other chunk stays as it is in the file.
  const kept = chunks.filter((c) => {
    if (c.type !== "iTXt" && c.type !== "tEXt" && c.type !== "zTXt") return true;
    return pngKeywordOf(c.data) !== XMP_PNG_KEYWORD;
  });
  const firstIdat = kept.findIndex((c) => c.type === "IDAT");
  if (firstIdat < 0) return null;

  // iTXt: keyword \0 compressionFlag(0) compressionMethod(0) languageTag \0
  // translatedKeyword \0 then UTF-8 XMP text (uncompressed).
  const xmpData = Buffer.concat([
    Buffer.from(XMP_PNG_KEYWORD, "latin1"),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from(xmp, "utf8"),
  ]);
  const xmpChunk = pngChunkToBuffer("iTXt", xmpData);

  const parts: Buffer[] = [PNG_SIGNATURE];
  kept.forEach((chunk, index) => {
    if (index === firstIdat) parts.push(xmpChunk);
    parts.push(chunk.raw);
  });
  return Buffer.concat(parts);
}

// --- JPEG ------------------------------------------------------------------

interface JpegSegment {
  marker: number;
  bytes: Buffer; // includes marker + length + payload
  payload: Buffer;
}

function parseJpegSegments(buffer: Buffer): { segments: JpegSegment[]; sosStart: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  const segments: JpegSegment[] = [];
  let pos = 2;
  while (pos + 2 <= buffer.length) {
    if (buffer[pos] !== 0xff) return null;
    const marker = buffer[pos + 1]!;
    if (marker === 0xff) { pos += 1; continue; } // fill byte before a marker
    if (marker === 0xda) return { segments, sosStart: pos }; // the scan: everything from here is image data
    if (marker === 0xd9) return null; // EOI before the scan
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { // markers with no length
      segments.push({ marker, bytes: buffer.subarray(pos, pos + 2), payload: Buffer.alloc(0) });
      pos += 2;
      continue;
    }
    if (pos + 4 > buffer.length) return null;
    const segLen = buffer.readUInt16BE(pos + 2);
    const segEnd = pos + 2 + segLen;
    if (segLen < 2 || segEnd > buffer.length) return null; // truncated segment
    segments.push({
      marker,
      bytes: buffer.subarray(pos, segEnd),
      payload: buffer.subarray(pos + 4, segEnd),
    });
    pos = segEnd;
  }
  return null; // SOS never reached
}

function isJpegXmpPayload(payload: Buffer): boolean {
  return (
    payload.length >= XMP_JPEG_NAMESPACE.length &&
    payload.subarray(0, XMP_JPEG_NAMESPACE.length).equals(Buffer.from(XMP_JPEG_NAMESPACE, "latin1"))
  );
}

function isJpegExifPayload(payload: Buffer): boolean {
  return payload.length >= 4 && latin1(payload, 0, 4) === "Exif";
}

function injectJpeg(buffer: Buffer, xmp: string): Buffer | null {
  const parsed = parseJpegSegments(buffer);
  if (!parsed) return null;
  const { segments, sosStart } = parsed;
  if (segments.length === 0 && sosStart === 2) return null; // no header segments at all

  const xmpPayload = Buffer.concat([
    Buffer.from(XMP_JPEG_NAMESPACE, "latin1"),
    Buffer.from(xmp, "utf8"),
  ]);
  if (xmpPayload.length > 65533) return null; // exceeds the 16-bit segment length field
  const xmpSegment = Buffer.alloc(4 + xmpPayload.length);
  xmpSegment[0] = 0xff;
  xmpSegment[1] = 0xe1;
  xmpSegment.writeUInt16BE(2 + xmpPayload.length, 2);
  xmpPayload.copy(xmpSegment, 4);

  // Drop existing XMP APP1 segments, then find the end of the leading
  // APP0/APP1(Exif)/APP2(ICC) run and insert the new XMP segment there.
  const kept = segments.filter((s) => !(s.marker === 0xe1 && isJpegXmpPayload(s.payload)));
  let insertAt = 0;
  for (let i = 0; i < kept.length; i++) {
    const s = kept[i]!;
    const leading =
      s.marker === 0xe0 ||
      s.marker === 0xe2 ||
      (s.marker === 0xe1 && isJpegExifPayload(s.payload));
    if (leading) {
      insertAt = i + 1;
    } else {
      break;
    }
  }

  const parts: Buffer[] = [buffer.subarray(0, 2)];
  kept.forEach((s, index) => {
    if (index === insertAt) parts.push(xmpSegment);
    parts.push(s.bytes);
  });
  if (insertAt >= kept.length) parts.push(xmpSegment);
  parts.push(buffer.subarray(sosStart));
  return Buffer.concat(parts);
}

// --- WebP ------------------------------------------------------------------

interface WebpChunk {
  fourcc: string;
  data: Buffer;
}

function parseWebpChunks(buffer: Buffer): WebpChunk[] | null {
  if (buffer.length < 12) return null;
  if (latin1(buffer, 0, 4) !== "RIFF" || latin1(buffer, 8, 12) !== "WEBP") return null;
  const chunks: WebpChunk[] = [];
  let pos = 12;
  while (pos + 8 <= buffer.length) {
    const fourcc = latin1(buffer, pos, pos + 4);
    const size = buffer.readUInt32LE(pos + 4);
    const dataEnd = pos + 8 + size;
    if (size > 0x7fffffff || dataEnd > buffer.length) return null; // truncated chunk
    chunks.push({ fourcc, data: buffer.subarray(pos + 8, dataEnd) });
    pos = dataEnd + (size % 2); // odd sizes carry one pad byte
  }
  if (pos !== buffer.length || chunks.length === 0) return null;
  return chunks;
}

function webpChunkToBuffer(fourcc: string, data: Buffer): Buffer {
  const padded = data.length % 2 === 1 ? Buffer.concat([data, Buffer.alloc(1)]) : data;
  const out = Buffer.alloc(8 + padded.length);
  out.write(fourcc, 0, "latin1");
  out.writeUInt32LE(data.length, 4);
  padded.copy(out, 8);
  return out;
}

// Reads canvas dimensions/alpha from the VP8 (lossy) bitstream header.
function vp8Dimensions(data: Buffer): { width: number; height: number; alpha: boolean } | null {
  if (data.length < 10) return null;
  if (data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
  const width = data.readUInt16LE(6) & 0x3fff;
  const height = data.readUInt16LE(8) & 0x3fff;
  if (width === 0 || height === 0) return null;
  return { width, height, alpha: false };
}

// Reads canvas dimensions/alpha from the VP8L (lossless) bitstream header:
// byte 0 is 0x2F, then 32-bit LE with width-1 (14b), height-1 (14b), alpha (1b).
function vp8lDimensions(data: Buffer): { width: number; height: number; alpha: boolean } | null {
  if (data.length < 5 || data[0] !== 0x2f) return null;
  const bits = data.readUInt32LE(1);
  const width = (bits & 0x3fff) + 1;
  const height = ((bits >>> 14) & 0x3fff) + 1;
  const alpha = ((bits >>> 28) & 1) === 1;
  if (width === 0 || height === 0) return null;
  return { width, height, alpha };
}

function buildVp8x(width: number, height: number, alpha: boolean): Buffer {
  const data = Buffer.alloc(10);
  data[0] = (alpha ? 0x10 : 0) | 0x04; // XMP flag, alpha flag when present
  // canvas width-1 / height-1 as 24-bit little-endian
  data[4] = (width - 1) & 0xff;
  data[5] = ((width - 1) >>> 8) & 0xff;
  data[6] = ((width - 1) >>> 16) & 0xff;
  data[7] = (height - 1) & 0xff;
  data[8] = ((height - 1) >>> 8) & 0xff;
  data[9] = ((height - 1) >>> 16) & 0xff;
  return webpChunkToBuffer("VP8X", data);
}

function injectWebp(buffer: Buffer, xmp: string): Buffer | null {
  const chunks = parseWebpChunks(buffer);
  if (!chunks) return null;
  const first = chunks[0]!;
  const xmpChunk = webpChunkToBuffer("XMP ", Buffer.from(xmp, "utf8"));
  let body: Buffer[];

  if (first.fourcc === "VP8X") {
    // Extended file: clear old XMP chunks, set the XMP flag, append at the end.
    if (first.data.length < 10) return null;
    const vp8x = Buffer.from(first.data);
    vp8x[0] = (vp8x[0]! & ~0x04) | 0x04;
    const rest = chunks
      .slice(1)
      .filter((c) => c.fourcc !== "XMP ")
      .map((c) => webpChunkToBuffer(c.fourcc, c.data));
    body = [webpChunkToBuffer("VP8X", vp8x), ...rest, xmpChunk];
  } else if (first.fourcc === "VP8 " || first.fourcc === "VP8L") {
    // Simple file: synthesize a VP8X header in front of the bitstream.
    const dims =
      first.fourcc === "VP8L" ? vp8lDimensions(first.data) : vp8Dimensions(first.data);
    if (!dims || dims.width > 0x1000000 || dims.height > 0x1000000) return null;
    body = [buildVp8x(dims.width, dims.height, dims.alpha), ...chunks.map((c) => webpChunkToBuffer(c.fourcc, c.data)), xmpChunk];
  } else {
    return null;
  }

  const bodyBuffer = Buffer.concat(body);
  const riffSize = 4 + bodyBuffer.length; // "WEBP" + the chunks
  if (riffSize > 0xfffffff6) return null; // exceeds the RIFF size field
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(riffSize, 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, bodyBuffer]);
}

// --- Public entry point ------------------------------------------------------

export function injectXmpLossless(
  buffer: Buffer,
  format: LosslessXmpFormat,
  xmp: string,
): Buffer | null {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
    if (format === "png") return injectPng(buffer, xmp);
    if (format === "jpeg") return injectJpeg(buffer, xmp);
    if (format === "webp") return injectWebp(buffer, xmp);
    return null;
  } catch {
    return null;
  }
}
