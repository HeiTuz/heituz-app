import type { PixelBuffer } from "./renderer";

/** Encodes straight RGBA bytes (row 0 on top) as a PNG without copying the pixel buffer. */
export async function pixelsToPngBlob(pixels: PixelBuffer): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("retouch_png_context_failed");
  const clamped = new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
  context.putImageData(new ImageData(clamped, pixels.width, pixels.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("retouch_png_encode_failed");
  return blob;
}
