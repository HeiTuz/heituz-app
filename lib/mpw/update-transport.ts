import { resolvePublicDownloadTarget } from "../grokImageDownloadPolicy.js";
import { pinnedHttpGet, PinnedBodyTooLarge, readPinnedBody, type PinnedHttpResponse } from "../pinnedHttpGet.js";

/**
 * The two files the MPW updater reads, and how it reads them: one GET each, to one host, with a time limit and a size
 * limit. The app only reads; it holds no token and never writes to the repository.
 *
 *   channel  https://raw.githubusercontent.com/HeiTuz/MPW/dist/imggen2/channel.json
 *   payload  https://raw.githubusercontent.com/HeiTuz/MPW/<distTag>/imggen2/payload.json
 *
 * Nothing that comes back is trusted here: `updater.ts` checks the signature and the hashes.
 */

export const MPW_UPDATE_HOST = "raw.githubusercontent.com";
const REPOSITORY = `https://${MPW_UPDATE_HOST}/HeiTuz/MPW`;
// A release's own tag: the only thing a signed pointer may put into the address.
const DIST_TAG = /^mpw-plugin-v\d+\.\d+\.\d+$/;

export const mpwChannelUrl = (): URL => new URL(`${REPOSITORY}/dist/imggen2/channel.json`);

export function mpwPayloadUrl(distTag: string): URL {
  if (!DIST_TAG.test(distTag)) throw new MpwUpdateFailure("payload-address");
  return new URL(`${REPOSITORY}/${distTag}/imggen2/payload.json`);
}

/** One GET to the destination, with the destination checked. Replaced in tests; the default allows this one https host only. */
export type MpwUpdateGet = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<PinnedHttpResponse>;

/** One-shot timers: the delay before the check and the time limit of each request. Tests fire them by hand. */
export interface MpwUpdateScheduler {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultMpwUpdateScheduler: MpwUpdateScheduler = {
  // Unreferenced: a waiting check never keeps the process alive.
  setTimeout: (run, ms) => { const handle = setTimeout(run, ms); handle.unref(); return handle; },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** A check that did not end with a usable release. `outcome` is the short word kept in the state and the log. */
export class MpwUpdateFailure extends Error {
  constructor(readonly outcome: string, readonly detail?: string) {
    super(detail === undefined ? outcome : `${outcome} (${detail})`);
    this.name = "MpwUpdateFailure";
  }
}

export const defaultMpwUpdateGet: MpwUpdateGet = async (url, headers, signal) => {
  // Refused before any lookup or connection: another scheme or host, a query, credentials.
  if (url.protocol !== "https:" || url.hostname !== MPW_UPDATE_HOST || url.port || url.search || url.username || url.password) throw new MpwUpdateFailure("destination-refused");
  // Resolved once and pinned, public addresses only (see grokImageDownloadPolicy.ts).
  const target = await resolvePublicDownloadTarget(url, signal);
  return pinnedHttpGet(target, signal, { headers });
};

export interface MpwFetchIo {
  readonly get: MpwUpdateGet;
  readonly scheduler: MpwUpdateScheduler;
  /** Aborted when the updater is stopped. */
  readonly stop: AbortSignal;
}

export interface MpwFetchRequest {
  /** The word failures are named by: `channel-timeout`, `payload-http`... */
  readonly what: "channel" | "payload";
  readonly headers: Record<string, string>;
  readonly maxBytes: number;
  /** From the request to the last byte of the body. */
  readonly timeoutMs: number;
}

export interface MpwFetched {
  readonly status: 200 | 304;
  readonly etag: string | null;
  /** The whole body of a 200; `null` for a 304. */
  readonly body: Buffer | null;
}

/** The error's code or name: enough to tell a refused connection from a failed lookup, and nothing a server sent. */
export function mpwErrorWord(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return (typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : error.name).slice(0, 60);
}

const TIMED_OUT = Symbol("timed out");
const STOPPED = Symbol("stopped");

/** Settles with `work`, or rejects as soon as the signal aborts: a transport that ignores the signal cannot hold the check. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    const settle = (value: T) => {
      if (!signal.aborted) return resolve(value);
      // Too late to be used: only released.
      try { late?.(value); } catch { /* nothing to release */ }
    };
    void work.then(settle, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function readResponse(response: PinnedHttpResponse, request: MpwFetchRequest, signal: AbortSignal): Promise<MpwFetched> {
  const etag = response.headers.get("etag");
  if (response.status === 304) { response.cancel(); return { status: 304, etag, body: null }; }
  // Anything else than the file itself is a failure. A redirect is not followed: the address is the release's own.
  if (response.status !== 200) { response.cancel(); throw new MpwUpdateFailure(`${request.what}-http`, String(response.status)); }
  try {
    return { status: 200, etag, body: await untilAborted(readPinnedBody(response, request.maxBytes), signal) };
  } catch (error) {
    response.cancel();
    if (error instanceof PinnedBodyTooLarge) throw new MpwUpdateFailure(`${request.what}-too-large`, `over ${request.maxBytes} bytes`);
    throw error;
  }
}

/**
 * One GET of one file. Gives the body of a 200 or the fact of a 304; every other end (another status, a body over the
 * limit, the time limit, a stopped updater, a transport error) is an MpwUpdateFailure.
 */
export async function fetchMpwUpdateFile(io: MpwFetchIo, url: URL, request: MpwFetchRequest): Promise<MpwFetched> {
  const controller = new AbortController();
  const onStop = () => controller.abort(STOPPED);
  io.stop.addEventListener("abort", onStop, { once: true });
  if (io.stop.aborted) onStop();
  const timer = io.scheduler.setTimeout(() => controller.abort(TIMED_OUT), request.timeoutMs);
  const { signal } = controller;
  try {
    signal.throwIfAborted();
    const response = await untilAborted(Promise.resolve().then(() => io.get(url, request.headers, signal)), signal, (late) => late.cancel());
    return await readResponse(response, request, signal);
  } catch (error) {
    if (signal.reason === STOPPED) throw new MpwUpdateFailure("stopped");
    if (signal.reason === TIMED_OUT) throw new MpwUpdateFailure(`${request.what}-timeout`, `${request.timeoutMs} ms`);
    if (error instanceof MpwUpdateFailure) throw error;
    throw new MpwUpdateFailure(`${request.what}-network`, mpwErrorWord(error));
  } finally {
    io.scheduler.clearTimeout(timer);
    io.stop.removeEventListener("abort", onStop);
  }
}
