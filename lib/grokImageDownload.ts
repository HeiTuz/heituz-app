import { pinnedHttpGet, PinnedGetFailure, type PinnedHttpResponse as PinnedImageResponse } from "./pinnedHttpGet.js";
import { detectImageMimeFromB64, detectVideoMimeFromB64 } from "./refs.js";
import { BoundedBodyFailure, MAX_IMAGE_BODY_BYTES, readBoundedBuffer } from "./boundedBody.js";
import { grokFetchWithRetry, type RetryResponse } from "./grokUpstreamRetry.js";
import { noteGenerationResponse } from "./generationEvidence.js";
import {
  resolveImageDownloadTarget, type GrokImageDownloadPolicy,
} from "./grokImageDownloadPolicy.js";

const MAX_IMAGE_REDIRECTS = 5;
/** A video body is far larger than an image; the 30s image budget is stretched to this once a non-image answer starts. */
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 90_000;
const IMAGE_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

interface PinnedRetryResponse extends RetryResponse { source: PinnedImageResponse }

class ImageDownloadFailure extends Error {
  constructor(message: string, readonly status = 502, readonly code = "GROK_IMAGE_DOWNLOAD_FAILED") {
    super(message);
  }
}

function cancelPinnedImageResponse(response: PinnedImageResponse): Promise<void> {
  try { void Promise.resolve(response.cancel()).catch(() => {}); } catch { /* cleanup only */ }
  return Promise.resolve(); // Never await an advisory cleanup promise.
}

function toRetryResponse(source: PinnedImageResponse): PinnedRetryResponse {
  const headers = new Headers();
  const retryAfter = source.headers.get("retry-after");
  if (retryAfter !== null) headers.set("retry-after", retryAfter);
  return { ok: source.status >= 200 && source.status < 300, status: source.status,
    headers, source, body: { cancel: () => cancelPinnedImageResponse(source) } };
}

async function fetchPinnedImageWithRetry(
  url: URL, policy: GrokImageDownloadPolicy, signal: AbortSignal,
): Promise<PinnedImageResponse> {
  let active: PinnedImageResponse | undefined;
  try {
    const result = await grokFetchWithRetry(async () => {
      const target = await resolveImageDownloadTarget(url, policy, signal);
      signal.throwIfAborted();
      active = await pinnedHttpGet(target, signal);
      return toRetryResponse(active);
    }, { replay: "safe", signal, label: "image-download" });
    signal.throwIfAborted();
    return result.source;
  } catch (error) {
    if (active) void cancelPinnedImageResponse(active);
    throw error;
  }
}

async function downloadImageHops(
  url: URL, policy: GrokImageDownloadPolicy, signal: AbortSignal, requestId?: string | null, onNonImage?: () => void,
) {
  const trustedOrigin = policy.trustedProxyOrigin ? new URL(policy.trustedProxyOrigin).origin : undefined;
  let trusted = trustedOrigin !== undefined && url.origin === trustedOrigin;
  let currentUrl = url;
  for (let redirects = 0; ; redirects++) {
    signal.throwIfAborted();
    const effectiveHopPolicy = trusted ? { trustedProxyOrigin: trustedOrigin } : {};
    const response = await fetchPinnedImageWithRetry(currentUrl, effectiveHopPolicy, signal);
    noteGenerationResponse(requestId, "download", {}, response.status);
    try {
      signal.throwIfAborted();
      if (IMAGE_REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        if (!location?.trim() || redirects >= MAX_IMAGE_REDIRECTS) {
          throw new ImageDownloadFailure("Image download redirect refused");
        }
        currentUrl = new URL(location, currentUrl);
        trusted = trusted && currentUrl.origin === trustedOrigin;
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new ImageDownloadFailure(`Image download failed: HTTP ${response.status}`);
      }
      const answered = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (answered && !answered.startsWith("image/")) onNonImage?.();
      const buffer = await readBoundedBuffer(response, { maxBytes: MAX_IMAGE_BODY_BYTES, signal });
      signal.throwIfAborted();
      const b64 = buffer.toString("base64");
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim()
        || detectImageMimeFromB64(b64) || detectVideoMimeFromB64(b64) || "image/png";
      return { buffer, b64, mime };
    } finally {
      void cancelPinnedImageResponse(response);
    }
  }
}

export async function downloadGrokImageUrl(
  url: string, signal?: AbortSignal, timeoutMs = 30_000, policy: GrokImageDownloadPolicy = {}, requestId?: string | null,
  videoTimeoutMs = VIDEO_DOWNLOAD_TIMEOUT_MS,
): Promise<{ buffer: Buffer; b64: string; mime: string }> {
  const controller = new AbortController();
  const combined = new AbortController();
  const onAbort = () => combined.abort(signal?.reason);
  const startedAt = Date.now();
  const fire = () => { controller.abort(); combined.abort(controller.signal.reason); };
  let timer = setTimeout(fire, timeoutMs);
  const extendForVideo = () => {
    clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, Math.max(timeoutMs, videoTimeoutMs) - (Date.now() - startedAt)));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) onAbort();
    combined.signal.throwIfAborted();
    const result = await downloadImageHops(new URL(url), policy, combined.signal, requestId, extendForVideo);
    combined.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (signal?.aborted) throw new ImageDownloadFailure("Generation canceled", 499, "GENERATION_CANCELED");
    if (controller.signal.aborted) throw new ImageDownloadFailure("Image download timed out", 504, "GROK_IMAGE_TIMEOUT");
    if (error instanceof BoundedBodyFailure) {
      throw new ImageDownloadFailure(error.reason === "too-large"
        ? "Image download exceeds 50MB limit" : "Image download was empty");
    }
    if (error instanceof ImageDownloadFailure) throw error;
    if (error instanceof PinnedGetFailure) throw new ImageDownloadFailure(error.message);
    // Never publish raw DNS/socket errors, URL parse errors or signed URL credentials.
    throw new ImageDownloadFailure("Image download failed");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
