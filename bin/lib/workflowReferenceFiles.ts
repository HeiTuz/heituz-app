import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

/**
 * The photos a workflow edit names, checked on the CLI's own disk before anything is created in the app: an absolute path of a
 * regular file whose bytes are a PNG, JPEG or WebP (by magic number, the same test the app's import makes) and whose base64 form
 * fits the reference limit. A file that fails never costs the app a session, a library file or an element.
 */

export type ReferenceMime = "image/png" | "image/jpeg" | "image/webp";

export interface ReferenceFile {
  readonly path: string;
  readonly basename: string;
  readonly mime: ReferenceMime;
  readonly bytes: Buffer;
  /** sha256 (hex) of the file as it is on this disk. The app stores its own copy (with metadata embedded), so this differs from the stored copy's. */
  readonly sourceSha256: string;
}

export type ReferenceFileCode = "WORKFLOW_REFERENCE_NOT_FOUND" | "WORKFLOW_REFERENCE_UNSUPPORTED" | "WORKFLOW_REFERENCE_TOO_LARGE";
export interface ReferenceFileFailure { readonly ok: false; readonly code: ReferenceFileCode; readonly message: string; readonly path: string }

/** The image type the bytes start with, by the same signatures the app's local import accepts. */
export function sniffReferenceMime(bytes: Buffer): ReferenceMime | null {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** The size of the base64 text of `byteLength` bytes, the unit the app's reference limit counts in. */
export const base64Length = (byteLength: number): number => Math.ceil(byteLength / 3) * 4;

async function readOne(path: string, maxB64Bytes: number): Promise<ReferenceFile | ReferenceFileFailure> {
  const failure = (code: ReferenceFileCode, message: string): ReferenceFileFailure => ({ ok: false, code, message, path });
  if (!isAbsolute(path)) return failure("WORKFLOW_REFERENCE_NOT_FOUND", `${path}: an absolute path is required`);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return failure("WORKFLOW_REFERENCE_NOT_FOUND", `${path}: no such file`);
  // The limit is known from the size alone, so a huge file is never read.
  if (base64Length(info.size) > maxB64Bytes) {
    return failure("WORKFLOW_REFERENCE_TOO_LARGE", `${path}: ${base64Length(info.size)} base64 bytes is over the ${maxB64Bytes} a reference may have`);
  }
  const bytes = await readFile(path).catch(() => null);
  if (!bytes) return failure("WORKFLOW_REFERENCE_NOT_FOUND", `${path}: the file cannot be read`);
  const mime = sniffReferenceMime(bytes);
  if (!mime) return failure("WORKFLOW_REFERENCE_UNSUPPORTED", `${path}: only PNG, JPEG and WebP photos are supported`);
  if (base64Length(bytes.length) > maxB64Bytes) {
    return failure("WORKFLOW_REFERENCE_TOO_LARGE", `${path}: ${base64Length(bytes.length)} base64 bytes is over the ${maxB64Bytes} a reference may have`);
  }
  return { path, basename: basename(path), mime, bytes, sourceSha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Every file or the first failure, in the order given. The same path named twice is read once. */
export async function readReferenceFiles(paths: readonly string[], maxB64Bytes: number): Promise<{ ok: true; files: Map<string, ReferenceFile> } | ReferenceFileFailure> {
  const files = new Map<string, ReferenceFile>();
  for (const path of paths) {
    if (files.has(path)) continue;
    const read = await readOne(path, maxB64Bytes);
    if ("ok" in read) return read;
    files.set(path, read);
  }
  return { ok: true, files };
}
