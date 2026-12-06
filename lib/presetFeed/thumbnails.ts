import { createHash } from "node:crypto";
import { mkdir, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { PRESET_FEED_THUMB_EDGE } from "../../shared/preset/feedTypes.js";

/**
 * Feed thumbnails: the short edge `PRESET_FEED_THUMB_EDGE` px (the cards show a centered square crop, so the short side is what must be sharp; the preview shows the whole picture), WebP, no metadata, always re-encoded (the published bytes are never
 * copied). The file name is a digest of the source image and the recipe, so the same picture under the same recipe is the same
 * file and an existing one is reused; a change of the recipe changes every name.
 */

export const THUMB_RECIPE = `v2:short${PRESET_FEED_THUMB_EDGE}:webp:q80:e4`;
export const THUMB_DIR = "thumbs";
const THUMB_NAME = /^[0-9a-f]{16}\.webp$/;
/** A source picture larger than this many pixels is refused instead of decoded (decompression-bomb guard). */
const MAX_INPUT_PIXELS = 100_000_000;

export function thumbName(sourceSha256: string): string {
  return `${createHash("sha256").update(`${sourceSha256}|${THUMB_RECIPE}`).digest("hex").slice(0, 16)}.webp`;
}

/** The picture could not be decoded or encoded (as opposed to the disk failing). */
export class ThumbDecodeError extends Error {}

export async function encodeThumb(bytes: Buffer): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: PRESET_FEED_THUMB_EDGE, height: PRESET_FEED_THUMB_EDGE, fit: "outside", withoutEnlargement: true })
      .webp({ quality: 80, effort: 4 })
      .toBuffer();
  } catch (error) {
    throw new ThumbDecodeError(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

/** Writes through a sibling temp file, so a reader never sees half a file. */
export async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile() && info.size > 0, () => false);
}

/** Makes the thumbnail of one source picture; an existing file of that name is kept. */
export async function ensureThumb(outDir: string, source: { readonly sha256: string; readonly bytes: Buffer }): Promise<{ readonly path: string; readonly written: boolean }> {
  const name = thumbName(source.sha256);
  const path = join(outDir, THUMB_DIR, name);
  const relative = `${THUMB_DIR}/${name}`;
  if (await exists(path)) return { path: relative, written: false };
  const encoded = await encodeThumb(source.bytes);
  await mkdir(join(outDir, THUMB_DIR), { recursive: true });
  await writeAtomic(path, encoded);
  return { path: relative, written: true };
}

/** Removes the thumbnails no preset names, and the temp files a stopped export left; other files are not touched. */
export async function pruneThumbs(outDir: string, keep: ReadonlySet<string>): Promise<number> {
  const directory = join(outDir, THUMB_DIR);
  const names = await readdir(directory).catch(() => [] as string[]);
  let removed = 0;
  for (const name of names) {
    const stale = THUMB_NAME.test(name) ? !keep.has(`${THUMB_DIR}/${name}`) : /\.tmp$/.test(name);
    if (!stale) continue;
    await unlink(join(directory, name));
    removed += 1;
  }
  return removed;
}
