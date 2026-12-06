// Golden warp map file: little-endian float32, rows from the top, (x, y) per cell. Maps are compared in memory; files are for --keep and debugging.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

export function encodeWarp(data) {
  const view = new DataView(new ArrayBuffer(data.length * 4));
  for (let i = 0; i < data.length; i += 1) view.setFloat32(i * 4, data[i], true);
  return Buffer.from(view.buffer);
}

export function decodeWarp(bytes) {
  if (bytes.byteLength % 4 !== 0) throw new Error(`warp file size ${bytes.byteLength} is not a multiple of 4`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data = new Float32Array(bytes.byteLength / 4);
  for (let i = 0; i < data.length; i += 1) data[i] = view.getFloat32(i * 4, true);
  return data;
}

export const warpSha256 = (data) => createHash("sha256").update(encodeWarp(data)).digest("hex");
export const writeWarp = (path, data) => writeFile(path, encodeWarp(data));
export const readWarp = async (path) => decodeWarp(await readFile(path));
