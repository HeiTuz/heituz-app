import { DEFAULT_MAX_SOURCE_BYTES } from "./detectTypes";

/** Pass decoded image bytes to the worker, never a blob: URL that its CSP cannot fetch. */
export async function detectionBlob(image: HTMLImageElement): Promise<Blob> {
  const url = new URL(image.currentSrc || image.src, location.href);
  if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== location.origin) {
    throw new Error("retouch_source_origin");
  }
  const response = await fetch(url.href);
  if (!response.ok) throw new Error("retouch_source_fetch");
  const blob = await response.blob();
  if (blob.size > DEFAULT_MAX_SOURCE_BYTES) throw new Error("retouch_source_size");
  return blob;
}
