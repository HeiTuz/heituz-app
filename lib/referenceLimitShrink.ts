import { createHash } from "node:crypto";
import { compressReferenceB64ForOAuth } from "./referenceImageCompress.js";

/**
 * A reference image that is over the reference limit is shrunk before the run is planned, deterministically: the same
 * bytes and the same limit always give the same result, and a photo that already fits is returned untouched (so the
 * hashes of the plans that were accepted before this existed do not move).
 *
 * The photos are face-identity references, so the shrink stays high (JPEG quality 90 and up) and the long edge stops
 * at 2048; the ladders are the ones `lib/referenceImageCompress.ts` already offers. Errors of that module
 * (`INVALID_REFERENCE_IMAGE`, `REF_TOO_LARGE`) are passed on as they are.
 */

export interface ShrunkReference { readonly b64: string; readonly shrunk: boolean }

/** Planning, execution and the MPW draft all read the same photos: a handful of results is all the reuse there is. */
const MAX_CACHE_ENTRIES = 4;
const cache = new Map<string, ShrunkReference>();

/** The input's own bytes and the budget decide the result, so they are what the cache is keyed by. */
const cacheKey = (b64: string, maxB64Bytes: number): string =>
  `${createHash("sha256").update(b64).digest("hex")}:${maxB64Bytes}`;

export async function shrinkReferenceToLimit(b64: string, maxB64Bytes: number): Promise<ShrunkReference> {
  if (b64.length <= maxB64Bytes) return { b64, shrunk: false };
  const key = cacheKey(b64, maxB64Bytes);
  const cached = cache.get(key);
  if (cached) return cached;
  const result = await compressReferenceB64ForOAuth(b64, {
    maxB64Bytes,
    maxEdge: 2048,
    qualityLadder: [92, 90],
    fallbackMaxEdge: 1536,
    fallbackQualityLadder: [90],
  });
  const shrunk: ShrunkReference = { b64: result.b64, shrunk: true };
  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(key, shrunk);
  return shrunk;
}
