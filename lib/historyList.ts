import { mkdir, readFile, readdir, stat } from "fs/promises";
import { join } from "path";
import { config } from "../config.js";
import { SEGMENTS_DIR_NAME } from "./appPaths.js";
import { readEmbeddedImageMetadataFromFile } from "./imageMetadataStore.js";
import { thumbPathForVideo, thumbUrlForVideo } from "./videoThumb.js";
import { thumbPathForImage, thumbUrlForImage } from "./imageThumb.js";
import { readImageDimensionsFromFile, type ImageDimensions } from "./imageDimensions.js";

import { errInfo } from "./errInfo.js";
async function listImageFiles(baseDir: string) {
  const out: Array<{ full: string; rel: string; name: string }> = [];

  async function walk(dir: string, depth: number) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === config.storage.trashDirName) continue;
      if (dir === baseDir && entry.name === SEGMENTS_DIR_NAME && entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory() && depth > 0) {
        await walk(full, depth - 1);
      } else if (entry.isFile() && /\.(png|jpe?g|webp|mp4)$/i.test(entry.name) && !entry.name.endsWith(".thumb.jpg")) {
        out.push({ full, rel: full.slice(baseDir.length + 1), name: entry.name });
      }
    }
  }

  await walk(baseDir, 2);
  return out;
}

const isPixelCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** Header measurements of files whose sidecar has no width/height, by path; a changed mtime or size measures again. */
const measuredDimensions = new Map<string, { stamp: string; dimensions: ImageDimensions | null }>();

/**
 * The pixels the file has. A sidecar written by this app says so itself; for older results the header is read once
 * and remembered. Nothing is written back: the user's files stay as they are.
 */
export async function pixelsOf(full: string, meta: { width?: unknown; height?: unknown } | null, st: { mtimeMs: number; size: number } | null, isVideo: boolean) {
  if (isVideo) return { width: null, height: null };
  if (isPixelCount(meta?.width) && isPixelCount(meta?.height)) return { width: meta.width, height: meta.height };
  if (!st) return { width: null, height: null };
  const stamp = `${st.mtimeMs}:${st.size}`;
  let known = measuredDimensions.get(full);
  if (known?.stamp !== stamp) {
    known = { stamp, dimensions: await readImageDimensionsFromFile(full) };
    measuredDimensions.set(full, known);
  }
  return { width: known.dimensions?.width ?? null, height: known.dimensions?.height ?? null };
}

export async function listHistoryRows(baseDir = config.storage.generatedDir) {
  await mkdir(baseDir, { recursive: true });
  const imgs = await listImageFiles(baseDir);
  const rows = await Promise.all(imgs.map(async ({ full, rel, name }) => {
    const st = await stat(full).catch(() => null);
    const meta = await readImageMetadata(full, rel);
    const isVideo = /\.mp4$/i.test(name);
    const encodedUrl = `/generated/${rel.split("/").map(encodeURIComponent).join("/")}`;
    let thumb: string | null = null;
    if (isVideo) {
      const thumbExists = await stat(thumbPathForVideo(full)).then(() => true, () => false);
      if (thumbExists) thumb = thumbUrlForVideo(encodedUrl);
    } else {
      const imgThumbExists = await stat(thumbPathForImage(full)).then(() => true, () => false);
      if (imgThumbExists) thumb = thumbUrlForImage(encodedUrl);
    }
    return {
      filename: rel,
      url: `/generated/${rel.split("/").map(encodeURIComponent).join("/")}`,
      thumb,
      mediaType: meta?.mediaType || (isVideo ? "video" : "image"),
      video: meta?.video || null,
      videoSeries: meta?.videoSeries || null,
      videoContinuity: meta?.videoContinuity || null,
      videoLineage: meta?.videoLineage || null,
      createdAt: meta?.createdAt || st?.mtimeMs || 0,
      prompt: meta?.prompt || null,
      userPrompt: meta?.userPrompt || meta?.prompt || null,
      ...(typeof meta?.actualPrompt === "string" ? { actualPrompt: meta.actualPrompt } : {}),
      ...(meta?.provider === 'kie' && meta.kie ? { kie: meta.kie } : {}),
      revisedPrompt: meta?.revisedPrompt || null,
      promptMode: meta?.promptMode || null,
      composerPrompt: meta?.composerPrompt ?? null,
      composerInsertedPrompts: meta?.composerInsertedPrompts ?? null,
      quality: meta?.quality || null,
      size: meta?.size || null,
      ...(await pixelsOf(full, meta, st, isVideo)),
      format: meta?.format || name.split(".").pop(),
      model: meta?.model || null,
      ...(meta?.provider === "api" && meta?.imageToolModel ? { imageToolModel: meta.imageToolModel } : {}),
      reasoningEffort: meta?.reasoningEffort ?? null,
      elapsed: meta?.elapsed ?? null,
      provider: meta?.provider || "oauth",
      providerUrl: meta?.providerUrl || null,
      usage: meta?.usage || null,
      webSearchCalls: meta?.webSearchCalls || 0,
      sessionId: meta?.sessionId || null,
      nodeId: meta?.nodeId || null,
      parentNodeId: meta?.parentNodeId || null,
      clientNodeId: meta?.clientNodeId || null,
      requestId: meta?.requestId || null,
      kind: meta?.kind || null,
      canvasVersion: Boolean(meta?.canvasVersion),
      ...(meta?.retouchBake ? { retouchBake: meta.retouchBake } : {}),
      canvasSourceFilename: meta?.canvasSourceFilename || null,
      canvasEditableFilename: meta?.canvasEditableFilename || null,
      canvasMergedAt: Number.isFinite(meta?.canvasMergedAt) ? meta.canvasMergedAt : null,
      annotationsBaked: Boolean(meta?.annotationsBaked),
      annotationSnapshot: meta?.annotationSnapshot ?? null,
      annotationOnly: Boolean(meta?.annotationOnly),
      refsCount: Number.isFinite(meta?.refsCount) ? meta.refsCount : 0,
      sequenceId: meta?.sequenceId || null,
      sequenceIndex: Number.isFinite(meta?.sequenceIndex) ? meta.sequenceIndex : null,
      sequenceTotalRequested: Number.isFinite(meta?.sequenceTotalRequested) ? meta.sequenceTotalRequested : null,
      sequenceTotalReturned: Number.isFinite(meta?.sequenceTotalReturned) ? meta.sequenceTotalReturned : null,
      sequenceStatus: meta?.sequenceStatus || null,
      // A layer decomposition's result: the base image or one layer, with what the provider said about it and the picture it was made from.
      ...(meta?.kind === "layer-decomposition" && meta.layer && typeof meta.layer === "object" ? { layer: meta.layer, derivedFrom: meta.derivedFrom ?? null } : {}),
    };
  }));

  rows.sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return b.filename < a.filename ? -1 : b.filename > a.filename ? 1 : 0;
  });

  return rows;
}

async function readImageSidecar(full: string, rel: string) {
  const sibling = full.replace(/\.(png|jpe?g|webp)$/i, ".json");
  const candidates = new Set([`${full}.json`]);
  if (sibling !== full) candidates.add(sibling);
  for (const candidate of candidates) {
    try {
      return JSON.parse(await readFile(candidate, "utf-8"));
    } catch (e) {
      const err = errInfo(e);
      if (err.code !== "ENOENT") console.warn("[history] sidecar parse fail:", rel, err.message);
    }
  }
  return null;
}

async function readImageMetadata(full: string, rel: string) {
  const sidecar = await readImageSidecar(full, rel);
  if (sidecar) return sidecar;
  if (/\.mp4$/i.test(full)) return null;
  try {
    const embedded = await readEmbeddedImageMetadataFromFile(full);
    return embedded.metadata;
  } catch (e) {
    const err = errInfo(e);
    if (err.code !== "ENOENT") console.warn("[history] embedded metadata read fail:", rel, err.message);
    return null;
  }
}
