// Paused draft: not registered or exposed in UI; functional export tests are pending.
import sharp from "sharp";
import { constants } from "node:fs";
import { open, mkdir, realpath, readFile, stat, writeFile, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";
import { safeGeneratedFilePath } from "./videoFrameExtract.js";

export const LOCAL_EXPORT_MAX_PIXELS = 32_000_000;
export const LOCAL_EXPORT_MAX_BYTES = 32 * 1024 * 1024;
export const LOCAL_EXPORT_KERNEL = sharp.kernel.lanczos3;
const active = new Set<string>();
export type LocalExport = {
  filename: string; sourceFilename: string; factor: 2 | 4; kernel: "lanczos3";
  source: { width: number; height: number }; output: { width: number; height: number };
  ai: false; downloadUrl: string;
};
export function exportError(code: string, status = 400): Error & { code: string; status: number } {
  return Object.assign(new Error(code), { code, status });
}
function validate(filename: unknown, factor: unknown): asserts filename is string {
  if (typeof filename !== "string" || basename(filename) !== filename || !/\.(png|jpe?g|webp)$/i.test(filename)) {
    throw exportError("LOCAL_EXPORT_INVALID_IMAGE");
  }
  if (factor !== 2 && factor !== 4) throw exportError("LOCAL_EXPORT_INVALID_FACTOR");
}
async function sourceBuffer(dir: string, filename: string) {
  const path = await safeGeneratedFilePath(dir, filename);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > LOCAL_EXPORT_MAX_BYTES) throw exportError("LOCAL_EXPORT_INPUT_LIMIT", 413);
    const buffer = await handle.readFile();
    if (buffer.length > LOCAL_EXPORT_MAX_BYTES) throw exportError("LOCAL_EXPORT_INPUT_LIMIT", 413);
    return buffer;
  } finally { await handle.close(); }
}
async function exportDirectory(dir: string) {
  const root = await realpath(dir);
  const target = join(root, ".local-exports");
  await mkdir(target, { recursive: true });
  const actual = await realpath(target);
  if (!actual.startsWith(`${root}${sep}`)) throw exportError("LOCAL_EXPORT_INVALID_PATH");
  return actual;
}
async function existingExport(path: string): Promise<LocalExport | null> {
  try {
    const result = JSON.parse(await readFile(`${path}.json`, "utf8")) as LocalExport;
    if (result.kernel === "lanczos3" && (await stat(path)).isFile()) return result;
  } catch { /* No completed export: create exclusively below. */ }
  return null;
}
async function saveExport(path: string, buffer: Buffer, result: LocalExport) {
  let created = false;
  try {
    await writeFile(path, buffer, { flag: "wx" });
    created = true;
    await writeFile(`${path}.json`, JSON.stringify(result, null, 2), { flag: "wx" });
  } catch (error) {
    if (created) await unlink(path);
    throw error;
  }
}
async function renderExport(dir: string, filename: string, factor: 2 | 4): Promise<LocalExport> {
  const input = await sourceBuffer(dir, filename);
  const metadata = await sharp(input, { limitInputPixels: LOCAL_EXPORT_MAX_PIXELS }).metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format ?? "") || (metadata.pages ?? 1) !== 1) {
    throw exportError("LOCAL_EXPORT_INVALID_IMAGE");
  }
  const rotated = (metadata.orientation ?? 1) >= 5;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  if (!width || !height || width * height * factor * factor > LOCAL_EXPORT_MAX_PIXELS) {
    throw exportError("LOCAL_EXPORT_PIXEL_LIMIT", 413);
  }
  const digest = createHash("sha256").update(filename).update(input).digest("hex");
  const exportFilename = `local-${digest}-${factor}x.png`;
  const path = join(await exportDirectory(dir), exportFilename);
  const cached = await existingExport(path);
  if (cached) return cached;
  const result: LocalExport = { filename: exportFilename, sourceFilename: filename, factor, kernel: "lanczos3",
    source: { width, height }, output: { width: width * factor, height: height * factor }, ai: false,
    downloadUrl: `/api/local-upscale/exports/${exportFilename}` };
  const output = await sharp(input, { limitInputPixels: LOCAL_EXPORT_MAX_PIXELS }).rotate()
    .resize(result.output.width, result.output.height, { fit: "fill", kernel: LOCAL_EXPORT_KERNEL })
    .png().toBuffer();
  await saveExport(path, output, result);
  return result;
}
/** Single active operation bounds memory. Repeated completed requests reuse immutable exports. */
export async function createLocalLanczosExport(dir: string, filename: unknown, factor: unknown): Promise<LocalExport> {
  validate(filename, factor);
  const key = `${resolve(dir)}:${filename}:${String(factor)}`;
  if (active.has(key)) throw exportError("LOCAL_EXPORT_DUPLICATE", 409);
  if (active.size) throw exportError("LOCAL_EXPORT_BUSY", 429);
  active.add(key);
  try { return await renderExport(dir, filename, factor as 2 | 4); }
  finally { active.delete(key); }
}
