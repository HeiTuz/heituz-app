// Extracts the embedded ICC colour profile (PNG iCCP chunk or JPEG APP2 "ICC_PROFILE" segments) and returns its sha256,
// or null when the file carries no profile. sharp's metadata reads every RGB profile's space as "srgb" and hasProfile is
// only a presence flag, so the hash is what actually tells two profiles apart; tests/retouch-golden-render-compare.test.ts
// covers an sRGB vs Display P3 pair on both PNG and JPEG.
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

/** The sha256 of the file's embedded ICC profile bytes, or null without one. */
export function profileSha256(bytes) {
  if (isPng(bytes)) return pngProfileSha256(bytes);
  if (isJpeg(bytes)) return jpegProfileSha256(bytes);
  return null;
}

const isPng = (bytes) => bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
const isJpeg = (bytes) => bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8;

/** Walks the chunk list; the first iCCP's deflate stream is the profile. */
function pngProfileSha256(bytes) {
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "iCCP") {
      const data = bytes.subarray(offset + 8, offset + 8 + length);
      const start = data.indexOf(0) + 2; // the profile name, then the compression method byte
      return createHash("sha256").update(inflateSync(data.subarray(start))).digest("hex");
    }
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return null;
}

/** Collects the APP2 ICC_PROFILE segments in sequence order and hashes the reassembled profile. */
function jpegProfileSha256(bytes) {
  let offset = 2;
  const segments = new Map();
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { offset += 2; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.readUInt16BE(offset + 2);
    const payload = bytes.subarray(offset + 4, offset + 2 + length);
    if (marker === 0xe2 && payload.toString("latin1", 0, 11) === "ICC_PROFILE") segments.set(payload[12], payload.subarray(14));
    offset += 2 + length;
  }
  if (!segments.size) return null;
  const profile = Buffer.concat([...segments.entries()].sort(([a], [b]) => a - b).map(([, segment]) => segment));
  return createHash("sha256").update(profile).digest("hex");
}
