import sharp from "sharp";
import { stat, writeFile } from "node:fs/promises";

const THUMB_WIDTH = 320;
const THUMB_QUALITY = 70;
// Guard against decompression-bomb memory exhaustion (default sharp limit is 268M px).
const MAX_INPUT_PIXELS = 100_000_000; // 100MP (e.g. ~10000x10000)

const RASTERIZABLE = /\.(png|jpe?g|webp)$/i;

export function thumbPathForImage(imagePath: string): string {
  // A non-raster path must never map onto itself: returning the input unchanged
  // would make callers treat the original as its own thumbnail and overwrite it.
  if (!RASTERIZABLE.test(imagePath)) return `${imagePath}.thumb.jpg`;
  return imagePath.replace(RASTERIZABLE, ".thumb.jpg");
}

export function thumbUrlForImage(imageUrl: string): string {
  if (!RASTERIZABLE.test(imageUrl)) return `${imageUrl}.thumb.jpg`;
  return imageUrl.replace(RASTERIZABLE, ".thumb.jpg");
}

const CHECKER_CELL = 8;
const CHECKER_LIGHT = "#f4f4f4";
const CHECKER_DARK = "#c9c9c9";

/** The checkerboard a transparent picture is shown on, as an image of exactly the thumbnail's size. */
function checkerboard(width: number, height: number): Buffer {
  const cells = `<pattern id="c" width="${CHECKER_CELL * 2}" height="${CHECKER_CELL * 2}" patternUnits="userSpaceOnUse">`
    + `<rect width="${CHECKER_CELL * 2}" height="${CHECKER_CELL * 2}" fill="${CHECKER_LIGHT}"/>`
    + `<rect width="${CHECKER_CELL}" height="${CHECKER_CELL}" fill="${CHECKER_DARK}"/>`
    + `<rect x="${CHECKER_CELL}" y="${CHECKER_CELL}" width="${CHECKER_CELL}" height="${CHECKER_CELL}" fill="${CHECKER_DARK}"/></pattern>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs>${cells}</defs><rect width="100%" height="100%" fill="url(#c)"/></svg>`);
}

/**
 * The thumbnail's bytes. A thumbnail is a JPEG, which has no alpha: left to the encoder, every transparent pixel turns black (a layer with
 * black text would become a black square). A picture with an alpha channel is put on a checkerboard first, so the thumbnail shows that it is
 * transparent. An opaque picture is not touched by this step.
 */
async function thumbnailBytes(input: string | Buffer): Promise<Buffer> {
  const source = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS });
  const { hasAlpha } = await source.metadata();
  const resized = source.resize({ width: THUMB_WIDTH, withoutEnlargement: true });
  if (!hasAlpha) return resized.jpeg({ quality: THUMB_QUALITY }).toBuffer();
  const { data, info } = await resized.png().toBuffer({ resolveWithObject: true });
  return sharp(data).composite([{ input: checkerboard(info.width, info.height), blend: "dest-over" }]).jpeg({ quality: THUMB_QUALITY }).toBuffer();
}

export async function generateImageThumbnail(imagePath: string): Promise<string> {
  const thumbPath = thumbPathForImage(imagePath);
  await writeFile(thumbPath, await thumbnailBytes(imagePath));
  return thumbPath;
}

export async function generateImageThumbnailFromBuffer(buffer: Buffer, outputPath: string): Promise<void> {
  await writeFile(thumbPathForImage(outputPath), await thumbnailBytes(buffer));
}

export async function imageThumbExists(imageFullPath: string): Promise<boolean> {
  try {
    await stat(thumbPathForImage(imageFullPath));
    return true;
  } catch {
    return false;
  }
}
