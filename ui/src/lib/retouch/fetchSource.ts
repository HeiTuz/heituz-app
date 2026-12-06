import { DetectorError } from "./detectTypes";

export interface FetchSourceDeps {
  fetch(url: string): Promise<Response>;
  /** Origin of the page that owns the worker. Only URLs of this origin (and data: URLs) are read. */
  origin: string;
}

/** Reads an image URL inside the worker: same origin only, and never more than `maxBytes`. */
export async function fetchSourceBlob(url: string, maxBytes: number, deps: FetchSourceDeps): Promise<Blob> {
  requireSameOrigin(url, deps.origin);
  const response = await deps.fetch(url);
  if (!response.ok) throw new DetectorError("decode", `Could not read the image (${response.status}).`);
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBytes) throw tooLarge(maxBytes);
  const type = response.headers.get("content-type") ?? "";
  if (!response.body) return limited(await response.blob(), maxBytes);
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge(maxBytes);
    }
    parts.push(value);
  }
  return new Blob(parts as BlobPart[], { type });
}

/** Rejects a Blob handed over directly when it is larger than the limit. */
export function requireWithinLimit(blob: Blob, maxBytes: number): Blob {
  return limited(blob, maxBytes);
}

function limited(blob: Blob, maxBytes: number): Blob {
  if (blob.size > maxBytes) throw tooLarge(maxBytes);
  return blob;
}

function tooLarge(maxBytes: number): DetectorError {
  return new DetectorError("decode", `The image is larger than the ${maxBytes} byte limit.`);
}

function requireSameOrigin(url: string, origin: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    throw new DetectorError("decode", "The image address is not a valid URL.");
  }
  if (parsed.protocol === "data:" || parsed.origin === origin) return;
  throw new DetectorError("decode", "The image must come from the same origin as the page.");
}
