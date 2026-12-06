import { setTimeout as sleep } from "node:timers/promises";
import sharp from "sharp";
import { config } from "../../config.js";
import { detectImageMimeFromB64 } from "../refs.js";
import { imageFormatFromMime } from "../routeHelpers.js";
import { logError } from "../logger.js";
import { downloadFailure, jobFailure, lookupFailure, resultVerdict, type FalFailureSettings, type JobVerdict } from "./failure.js";
import type { FalReceiptStore } from "./receipt.js";
import { FalError, type FalCheckpoint, type FalImageOut, type FalLookupPort, type FalRef, type FalResultFacts } from "./types.js";

/**
 * Waits for a queued request to finish and brings its image home. The same code serves the first run and every later
 * look-up, and it only ever reads: it is given a `FalLookupPort`, which has no way to submit.
 */

export interface FalSettings extends FalFailureSettings {
  readonly pollInitialMs: number;
  readonly pollMaxMs: number;
  /** Replaces the whole poll schedule with one fixed delay (tests). */
  readonly pollDelayMs?: number | undefined;
  readonly lookupAttempts: number;
  /** The first wait between tries of a failed GET; it doubles each try. 0 turns waiting off (tests). */
  readonly lookupRetryDelayMs: number;
  /** Cap of that wait; defaults to config.fal.lookupRetryMaxMs. */
  readonly lookupRetryMaxMs?: number | undefined;
  /** Cap of a wait fal asked for with Retry-After; defaults to config.fal.retryAfterMaxMs. */
  readonly retryAfterMaxMs?: number | undefined;
  /** Replaces the real wait (tests inject a clock instead of sleeping). */
  readonly sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly now: () => number;
}

export interface FalCollectHooks {
  /** The bytes are in hand and valid as an image: keep them before anything else is done with them. */
  keep(b64: string, ext: string): Promise<void>;
  onQueue?: ((info: { position: number | null }) => void) | undefined;
  /** The state fal reported last, for the note a cancel leaves on the receipt. */
  onState?: ((state: string) => void) | undefined;
  checkpoint?: FalCheckpoint | undefined;
}

export interface FalCollected {
  readonly b64: string;
  readonly ext: string;
  readonly mime: string;
  readonly facts: FalResultFacts;
}

interface Collector {
  readonly port: FalLookupPort;
  readonly receipts: FalReceiptStore;
  readonly settings: FalSettings;
  readonly attemptId: string;
  readonly ref: FalRef;
  readonly signal: AbortSignal;
}

const PROGRESS_FACTOR = 1.5;

function receiptOf(c: Collector) {
  const receipt = c.receipts.read(c.attemptId);
  if (!receipt) throw new FalError("FAL_RECEIPT_MISSING", "The receipt of this attempt is missing", { outcome: "unknown", lookup: false });
  return receipt;
}

/** What fal asked for with Retry-After on a 429/5xx, in ms (the direct port puts it on its error as `retryAfterMs`). */
function retryAfterOf(error: unknown): number | null {
  const value = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The wait before try `attempt + 2`: doubling from the first delay up to a cap, or what fal asked for (up to its own cap), whichever is longer. */
function retryDelayMs(settings: FalSettings, attempt: number, error: unknown): number {
  if (settings.lookupRetryDelayMs <= 0) return 0;
  const backoff = Math.min(settings.lookupRetryDelayMs * 2 ** attempt, settings.lookupRetryMaxMs ?? config.fal.lookupRetryMaxMs);
  const asked = retryAfterOf(error);
  return asked === null ? backoff : Math.max(backoff, Math.min(asked, settings.retryAfterMaxMs ?? config.fal.retryAfterMaxMs));
}

async function waitFor(c: Collector, ms: number): Promise<void> {
  if (ms <= 0) return;
  await (c.settings.sleep ? c.settings.sleep(ms, c.signal) : sleep(ms, undefined, { signal: c.signal }));
}

/** A GET tried a few times, waiting longer each time. A cancel or a local timeout is not retried; anything else is, then judged as a look-up failure. */
async function lookedUp<T>(c: Collector, call: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < c.settings.lookupAttempts; attempt++) {
    c.signal.throwIfAborted();
    try {
      return await call();
    } catch (error) {
      c.signal.throwIfAborted();
      last = error;
      if (error instanceof FalError) break;
      if (attempt + 1 < c.settings.lookupAttempts) await waitFor(c, retryDelayMs(c.settings, attempt, error));
    }
  }
  throw lookupFailure(last, receiptOf(c), c.settings.now(), c.settings);
}

/** fal's verdict on the job is in: it goes on the receipt (what was seen, what it may have cost) and ends the attempt. */
function settle(c: Collector, verdict: JobVerdict): never {
  c.receipts.update(c.attemptId, { status: verdict.error.outcome === "unknown" ? "unknown" : "failed", failure: { code: verdict.error.code, charge: verdict.charge,
    ...(verdict.errorType ? { errorType: verdict.errorType } : {}) } });
  throw verdict.error;
}

/** The result GET. A model-level error it answers with is fal's verdict on the job; any other failure is a failed look-up. */
function resultOf(c: Collector) {
  return lookedUp(c, async () => {
    try {
      return await c.port.result(c.ref, c.signal);
    } catch (error) {
      const verdict = resultVerdict(error);
      if (verdict) settle(c, verdict);
      throw error;
    }
  });
}

async function untilCompleted(c: Collector, hooks: FalCollectHooks): Promise<void> {
  let delay = c.settings.pollDelayMs ?? c.settings.pollInitialMs;
  for (;;) {
    const status = await lookedUp(c, () => c.port.status(c.ref, c.signal));
    hooks.onState?.(status.state);
    if (status.state === "COMPLETED") {
      if (receiptOf(c).firstCompletedAt === undefined) c.receipts.update(c.attemptId, { firstCompletedAt: c.settings.now() });
      // An error with no type says nothing this lane can classify: the result decides (an image there is kept, a model-level error there is the verdict).
      if (status.errorType !== undefined) settle(c, jobFailure(status));
      return;
    }
    hooks.onQueue?.({ position: status.queuePosition ?? null });
    await sleep(delay, undefined, { signal: c.signal });
    if (c.settings.pollDelayMs === undefined) delay = Math.min(Math.round(delay * PROGRESS_FACTOR), c.settings.pollMaxMs);
  }
}

async function measured(bytes: Uint8Array): Promise<{ width: number | null; height: number | null }> {
  try {
    const meta = await sharp(Buffer.from(bytes), { failOn: "none" }).metadata();
    return { width: meta.width ?? null, height: meta.height ?? null };
  } catch (error) {
    logError("fal", "output_size_unreadable", error);
    return { width: null, height: null };
  }
}

interface Fetched {
  readonly file: { readonly bytes: Uint8Array; readonly contentType?: string | undefined };
  readonly b64: string;
  readonly mime: string;
  readonly ext: string;
}

/** One result file, fetched and checked to be an image. A file that cannot be had, or is not one, is asked for again later (never a verdict about the job). */
async function fetchImage(c: Collector, image: FalImageOut): Promise<Fetched> {
  let file;
  try {
    file = image.readCompleted ? await image.readCompleted(c.signal) : await c.port.download(image.url, c.signal);
  } catch (error) {
    c.signal.throwIfAborted();
    throw downloadFailure(error, receiptOf(c), c.settings.now(), c.settings);
  }
  const b64 = Buffer.from(file.bytes).toString("base64");
  const mime = detectImageMimeFromB64(b64);
  // Something that is not an image (an error page behind a good status) is not a result; the file is asked for again later.
  if (!mime) throw new FalError("FAL_DOWNLOAD_FAILED", "The file fal pointed to is not an image; it is fetched again later", { outcome: "unknown" });
  return { file, b64, mime, ext: imageFormatFromMime(mime) };
}

async function factsOf(c: Collector, fetched: Fetched, image: FalImageOut, billableUnits: string | null): Promise<FalResultFacts> {
  const size = await measured(fetched.file.bytes);
  return { requestId: c.ref.requestId, endpointId: c.ref.endpointId, billableUnits, falWidth: image.width ?? null, falHeight: image.height ?? null, ...size,
    contentType: fetched.file.contentType ?? image.contentType ?? null };
}

/** fal finished and answered 200, but with no image of a shape this lane reads: no verdict, so the request is looked up again and the node stays held. */
function noImage(c: Collector, billableUnits: string | null): never {
  // fal changes output shapes by model, and a paid result may be waiting (kept for days, free to fetch). Only an error type fal names is a verdict.
  if (billableUnits) c.receipts.update(c.attemptId, { billableUnits });
  throw new FalError("FAL_RESULT_NO_IMAGE", "fal finished the request but its result holds no image this app can read; it is looked up again later", { outcome: "unknown" });
}

/** Waits until fal reports the request finished, fetches its first image, keeps the bytes, and records what was seen. */
export async function collectFalResult(c: Collector, hooks: FalCollectHooks): Promise<FalCollected> {
  await untilCompleted(c, hooks);
  const result = await resultOf(c);
  const image = result.images[0];
  if (!image) noImage(c, result.billableUnits);
  const fetched = await fetchImage(c, image);
  await hooks.checkpoint?.("file-downloaded");
  await hooks.keep(fetched.b64, fetched.ext);
  await hooks.checkpoint?.("file-kept");
  const facts = await factsOf(c, fetched, image, result.billableUnits);
  c.receipts.update(c.attemptId, { facts, ...(result.billableUnits ? { billableUnits: result.billableUnits } : {}) });
  return { b64: fetched.b64, ext: fetched.ext, mime: fetched.mime, facts };
}
