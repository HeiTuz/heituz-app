import type { DecodedImage } from "./detectWorkerHandler";
import { scaleToMaxEdge } from "./detectScale";
import type { DetectSource, Size } from "./detectTypes";
import { fetchSourceBlob, requireWithinLimit } from "./fetchSource";
import { HEADER_BYTES, orientedSize, readImageHeader } from "./imageHeader";

/** The browser calls decodeInWorker uses; tests hand in fakes. */
export interface DecodeDeps {
  createBitmap(blob: Blob, options?: ImageBitmapOptions): Promise<ImageBitmap>;
}

const browserDeps: DecodeDeps = { createBitmap: (blob, options) => (options ? createImageBitmap(blob, options) : createImageBitmap(blob)) };

/**
 * Decodes and shrinks an image inside the worker so the page thread never touches the pixels. The size comes from the
 * file header, so a large image is decoded straight to the small size; when the header cannot be read, or the decoder
 * disagrees with it, the whole image is decoded first and shrunk afterwards.
 */
export async function decodeInWorker(source: DetectSource, maxEdge: number, maxSourceBytes: number, deps: DecodeDeps = browserDeps): Promise<DecodedImage> {
  const blob = typeof source === "string"
    ? await fetchSourceBlob(source, maxSourceBytes, { fetch: (url) => fetch(url), origin: self.location.origin })
    : requireWithinLimit(source, maxSourceBytes);
  const header = await headerOf(blob);
  if (header) {
    const reduced = await decodeReduced(blob, orientedSize(header), maxEdge, deps);
    if (reduced) return reduced;
  }
  return decodeFull(blob, maxEdge, deps);
}

async function headerOf(blob: Blob): Promise<ReturnType<typeof readImageHeader>> {
  try {
    return readImageHeader(new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer()));
  } catch {
    return null;
  }
}

/** Null when no reduction is needed or the reduced decode did not give the size the header promised. */
async function decodeReduced(blob: Blob, original: Size, maxEdge: number, deps: DecodeDeps): Promise<DecodedImage | null> {
  const input = scaleToMaxEdge(original.width, original.height, maxEdge);
  if (input.scale === 1) return null;
  let small: ImageBitmap;
  try {
    small = await deps.createBitmap(blob, { resizeWidth: input.width, resizeHeight: input.height, resizeQuality: "high" });
  } catch {
    return null;
  }
  if (small.width !== input.width || small.height !== input.height) {
    small.close();
    return null;
  }
  return { original, input: { width: input.width, height: input.height }, pixels: small, close: () => small.close() };
}

async function decodeFull(blob: Blob, maxEdge: number, deps: DecodeDeps): Promise<DecodedImage> {
  const full = await deps.createBitmap(blob);
  const original = { width: full.width, height: full.height };
  const input = scaleToMaxEdge(full.width, full.height, maxEdge);
  if (input.scale === 1) return { original, input, pixels: full, close: () => full.close() };
  try {
    const small = await deps.createBitmap(full as unknown as Blob, { resizeWidth: input.width, resizeHeight: input.height, resizeQuality: "high" });
    return { original, input: { width: input.width, height: input.height }, pixels: small, close: () => small.close() };
  } finally {
    full.close();
  }
}
