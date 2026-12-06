/** Network plumbing for the preset feed: limited fetch, stop handling and shared jobs. It knows nothing about the feed itself. */

export interface TransportDeps {
  readonly fetch: FeedFetch;
  readonly timeoutMs?: number;
}

export const REQUEST_TIMEOUT_MS = 30_000;

export type FeedFailureCode = "aborted" | "network" | "timeout" | "redirect" | "status" | "too_large" | "bad_type" | "bad_body" | "storage";

export class FeedFetchError extends Error {
  constructor(readonly code: FeedFailureCode, message: string) {
    super(message);
  }
}

export interface FeedFetchInit {
  readonly method: "GET";
  readonly redirect: "error";
  readonly credentials: "omit";
  readonly headers: Record<string, string>;
  readonly signal: AbortSignal;
}

export interface FeedFetchResponse {
  readonly status: number;
  readonly redirected: boolean;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
}

export type FeedFetch = (url: string, init: FeedFetchInit) => Promise<FeedFetchResponse>;

const EMPTY = new Uint8Array(0);

export function failureCode(error: unknown): FeedFailureCode {
  return error instanceof FeedFetchError ? error.code : "storage";
}

export interface Fetched {
  readonly status: 200 | 304;
  readonly headers: { get(name: string): string | null };
  readonly bytes: Uint8Array;
}

/** Ends a request when the caller's signal aborts or the time runs out, and says which of the two it was. */
interface Stopper {
  readonly signal: AbortSignal;
  guard<T>(work: Promise<T>): Promise<T>;
  abort(): void;
  dispose(): void;
}

function createStopper(timeoutMs: number, callerSignal: AbortSignal): Stopper {
  const controller = new AbortController();
  let timedOut = false;
  const stopCode = (): FeedFailureCode => (timedOut ? "timeout" : "aborted");
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onCallerAbort = () => controller.abort();
  callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(new FeedFetchError(stopCode(), "request stopped")), { once: true });
  });
  aborted.catch(() => undefined);
  const guard = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([work, aborted]).catch((error: unknown) => {
      if (error instanceof FeedFetchError) throw error;
      if (controller.signal.aborted) throw new FeedFetchError(stopCode(), "request stopped");
      const redirect = error instanceof Error && /redirect/i.test(error.message);
      throw new FeedFetchError(redirect ? "redirect" : "network", error instanceof Error ? error.message : "request failed");
    });
  const dispose = () => {
    clearTimeout(timer);
    callerSignal.removeEventListener("abort", onCallerAbort);
  };
  return { signal: controller.signal, guard, abort: () => controller.abort(), dispose };
}

/** Throws for a response that cannot be used; returns the result for a 304 and null when the body should be read. */
async function screenResponse(response: FeedFetchResponse, maxBytes: number): Promise<Fetched | null> {
  const refuse = async (error: FeedFetchError): Promise<never> => {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  };
  const redirected = response.redirected || (response.status >= 300 && response.status < 400 && response.status !== 304);
  if (redirected) return refuse(new FeedFetchError("redirect", "redirect refused"));
  if (response.status === 304) return { status: 304, headers: response.headers, bytes: EMPTY };
  if (response.status !== 200) return refuse(new FeedFetchError("status", "HTTP " + response.status));
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) return refuse(new FeedFetchError("too_large", "content-length over the limit"));
  return null;
}

async function readBody(body: ReadableStream<Uint8Array>, stopper: Stopper, maxBytes: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await stopper.guard(reader.read());
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new FeedFetchError("too_large", "body over the limit");
      chunks.push(value);
    }
  } catch (error) {
    stopper.abort();
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function fetchLimited(deps: TransportDeps, url: URL, headers: Record<string, string>, maxBytes: number, callerSignal: AbortSignal): Promise<Fetched> {
  if (callerSignal.aborted) throw new FeedFetchError("aborted", "request aborted");
  const stopper = createStopper(deps.timeoutMs ?? REQUEST_TIMEOUT_MS, callerSignal);
  try {
    const response = await stopper.guard(deps.fetch(url.href, { method: "GET", redirect: "error", credentials: "omit", headers, signal: stopper.signal }));
    const settled = await screenResponse(response, maxBytes);
    if (settled) return settled;
    if (!response.body) throw new FeedFetchError("bad_body", "response has no body");
    return { status: 200, headers: response.headers, bytes: await readBody(response.body, stopper, maxBytes) };
  } finally {
    stopper.dispose();
  }
}

/** One network job that several callers may wait for; it is aborted when the last of them stops waiting. */
export interface Job<T> {
  readonly controller: AbortController;
  readonly promise: Promise<T>;
  waiters: number;
  settled: boolean;
}

export function startJob<T>(work: (signal: AbortSignal) => Promise<T>, onSettled: (job: Job<T>) => void): Job<T> {
  const controller = new AbortController();
  const job: Job<T> = {
    controller, waiters: 0, settled: false,
    promise: work(controller.signal).finally(() => {
      job.settled = true;
      onSettled(job);
    }),
  };
  job.promise.catch(() => undefined);
  return job;
}

/** Resolves with the job's result, or rejects with an "aborted" error as soon as the caller's signal aborts. */
export function joinJob<T>(job: Job<T>, signal: AbortSignal): Promise<T> {
  job.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      job.waiters -= 1;
      if (job.waiters === 0 && !job.settled) job.controller.abort();
      reject(new FeedFetchError("aborted", "caller stopped waiting"));
    };
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    job.promise.then(
      (value) => { signal.removeEventListener("abort", stop); resolve(value); },
      (error: unknown) => { signal.removeEventListener("abort", stop); reject(error); },
    );
  });
}
