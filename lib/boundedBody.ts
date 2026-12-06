/**
 * Reads a response body while counting its bytes, so a stream with no (or a lying) content-length cannot grow without
 * bound. Shared by the Grok image download (lib/grokImageDownload.ts) and the /images JSON response (lib/grokImageCore.ts).
 *
 * The declarations below are deliberately plain top-level ones with a trailing export list: tests/_grokDownloadRetryCases.ts
 * evaluates them from source by name.
 */

/** Largest image body, or image JSON response, that is read into memory. */
const MAX_IMAGE_BODY_BYTES = 50 * 1024 * 1024;

class BoundedBodyFailure extends Error {
  constructor(readonly reason: "too-large" | "empty") { super(reason); }
}

interface BoundedBodySource {
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
  cancel(): unknown;
}

function cancelBody(source: BoundedBodySource): void {
  try { void Promise.resolve(source.cancel()).catch(() => {}); } catch { /* cleanup only */ }
}

/**
 * A declared content-length over the limit is refused before reading; otherwise the stream is cut the moment the running
 * total passes it. An empty body is a failure too.
 */
async function readBoundedBuffer(
  response: BoundedBodySource, options: { maxBytes: number; signal?: AbortSignal },
): Promise<Buffer> {
  const { signal } = options;
  let abortRead: (() => void) | undefined;
  // A stalled stream never yields, so the loop's own throwIfAborted is not enough: the abort itself ends the wait.
  const aborted = new Promise<never>((_, reject) => {
    abortRead = () => { cancelBody(response); reject(signal?.reason); };
    signal?.addEventListener("abort", abortRead, { once: true });
  });
  aborted.catch(() => {});
  try {
    signal?.throwIfAborted();
    if (Number(response.headers.get("content-length")) > options.maxBytes) {
      throw new BoundedBodyFailure("too-large");
    }
    const body = response.body;
    if (!body) throw new BoundedBodyFailure("empty");
    const reading = (async () => {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of body) {
        signal?.throwIfAborted();
        total += chunk.byteLength;
        if (total > options.maxBytes) throw new BoundedBodyFailure("too-large");
        chunks.push(Buffer.from(chunk));
      }
      signal?.throwIfAborted();
      if (!total) throw new BoundedBodyFailure("empty");
      return Buffer.concat(chunks, total);
    })();
    reading.catch(() => {});
    return await Promise.race([reading, aborted]);
  } catch (error) {
    cancelBody(response);
    throw error;
  } finally {
    if (abortRead) signal?.removeEventListener("abort", abortRead);
  }
}

async function readBoundedText(
  response: BoundedBodySource, maxBytes: number, signal?: AbortSignal,
): Promise<string> {
  return (await readBoundedBuffer(response, { maxBytes, ...(signal ? { signal } : {}) })).toString("utf8");
}

export { MAX_IMAGE_BODY_BYTES, BoundedBodyFailure, readBoundedBuffer, readBoundedText };
export type { BoundedBodySource };
