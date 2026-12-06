import { unlink, readFile, access, mkdir, realpath } from "fs/promises";
import { dirname, resolve, sep } from "path";
import { randomBytes } from "crypto";
import { config } from "../config.js";
import { embedImageMetadataLossless, isSupportedMetadataFormat } from "./imageMetadataStore.js";
import { invalidateHistoryIndex } from "./historyIndex.js";
import { discardStaged, linkStaged, stageFile, type StagedFile } from "./atomicPublish.js";

export function newNodeId() {
  return "n_" + randomBytes(config.ids.nodeHexBytes).toString("hex");
}

interface SaveNodeOptions {
  nodeId: string;
  b64: string;
  meta: Record<string, unknown>;
  ext?: string;
  generatedDir?: string;
}

export async function saveNode(rootDir: string, { nodeId, b64, meta, ext = "png", generatedDir = config.storage.generatedDir }: SaveNodeOptions) {
  if (typeof ext !== "string" || !isSupportedMetadataFormat(ext)) {
    throw Object.assign(new Error("Format must be png, jpeg, jpg, or webp."), { code: "INVALID_FORMAT", status: 400 });
  }
  const filename = `${nodeId}.${ext}`;
  const imagePath = resolveGeneratedPath(rootDir, filename, generatedDir);
  const metadataPath = resolveGeneratedPath(rootDir, filename + ".json", generatedDir);
  await mkdir(generatedDir, { recursive: true });
  const imageMeta = {
    ...meta,
    kind: meta?.kind || "node",
    nodeId: meta?.nodeId || nodeId,
    format: meta?.format || ext,
  };
  const rawBuffer = Buffer.from(b64, "base64");
  const embedded = await embedImageMetadataLossless(rawBuffer, ext, imageMeta) as { embedded: boolean; warning?: string; buffer: Buffer };
  if (!embedded.embedded) {
    console.warn("[nodeStore] metadata embed skipped:", embedded.warning);
  }
  await writeNewNodeFiles(imagePath, metadataPath, embedded.buffer, JSON.stringify(meta, null, 2));
  invalidateHistoryIndex();
  return { filename };
}

// Publish both immutable version files without ever replacing one. Each is staged and
// fsynced first; the sidecar is linked before the image so a visible image is always complete.
// On a collision or failure only the files created by this attempt are removed.
async function writeNewNodeFiles(imagePath: string, metadataPath: string, image: Buffer, metadata: string): Promise<void> {
  const dir = dirname(imagePath);
  const staged: StagedFile[] = [];
  let metadataLinked = false;
  try {
    const stagedImage = await stageFile(dir, image);
    staged.push(stagedImage);
    const stagedMetadata = await stageFile(dir, Buffer.from(metadata));
    staged.push(stagedMetadata);
    await linkStaged(stagedMetadata, metadataPath, { allowIdentical: false });
    metadataLinked = true;
    await linkStaged(stagedImage, imagePath, { allowIdentical: false });
  } catch (error) {
    if (metadataLinked) await unlink(metadataPath).catch(() => undefined);
    throw error;
  } finally {
    for (const file of staged) await discardStaged(file);
  }
}

export async function loadNodeB64(rootDir: string, filename: string, generatedDir = config.storage.generatedDir) {
  const p = resolveGeneratedPath(rootDir, filename, generatedDir);
  try { await access(p); } catch {
    const err = new Error(`Node file not found: ${filename}`) as Error & { code?: string; status?: number };
    err.code = "NODE_NOT_FOUND";
    err.status = 404;
    throw err;
  }
  const containedPath = await resolveCanonicalGeneratedPath(rootDir, p, generatedDir);
  const buf = await readFile(containedPath);
  return buf.toString("base64");
}

export async function loadNodeMeta(rootDir: string, nodeId: string, ext = "png", generatedDir = config.storage.generatedDir) {
  try {
    const metadataPath = resolveGeneratedPath(rootDir, `${nodeId}.${ext}.json`, generatedDir);
    const containedPath = await resolveCanonicalGeneratedPath(rootDir, metadataPath, generatedDir);
    return JSON.parse(await readFile(containedPath, "utf-8"));
  } catch {
    return null;
  }
}

export async function loadAssetB64(rootDir: string, externalSrc: string, generatedDir = config.storage.generatedDir) {
  const p = resolveGeneratedPath(rootDir, externalSrc, generatedDir);
  try { await access(p); } catch {
    const err = new Error(`Asset file not found: ${externalSrc}`) as Error & { code?: string; status?: number };
    err.code = "NODE_NOT_FOUND";
    err.status = 404;
    throw err;
  }
  const containedPath = await resolveCanonicalGeneratedPath(rootDir, p, generatedDir);
  const buf = await readFile(containedPath);
  return buf.toString("base64");
}

async function resolveCanonicalGeneratedPath(rootDir: string, path: string, generatedDir: string) {
  const canonicalRoot = await realpath(generatedDir);
  const canonicalPath = await realpath(path);
  // Reuse the explicit-dir boundary after resolving directory and leaf symlinks.
  return resolveGeneratedPath(rootDir, canonicalPath, canonicalRoot);
}

function resolveGeneratedPath(rootDir: string, relPath: string, generatedDir = config.storage.generatedDir) {
  void rootDir;
  if (typeof relPath !== "string" || relPath.length === 0) {
    const err = new Error("Asset path is required") as Error & { code?: string; status?: number };
    err.code = "NODE_SOURCE_INVALID";
    err.status = 400;
    throw err;
  }
  const baseDir = resolve(generatedDir);
  const target = resolve(baseDir, relPath);
  const prefix = baseDir.endsWith(sep) ? baseDir : baseDir + sep;
  if (target !== baseDir && !target.startsWith(prefix)) {
    const err = new Error(`Asset path escapes generated/: ${relPath}`) as Error & { code?: string; status?: number };
    err.code = "NODE_SOURCE_INVALID";
    err.status = 400;
    throw err;
  }
  return target;
}
