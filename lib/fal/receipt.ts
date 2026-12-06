import type Database from "better-sqlite3";
import { getDb } from "../db.js";
import { logError } from "../logger.js";
import type { FalCharge, FalRef, FalResultFacts, FalSidecarContext } from "./types.js";

/**
 * What the lane writes down about one attempt, before it calls fal and after. The key is the ATTEMPT id, not the job
 * id: one attempt makes at most one POST, and `INSERT OR IGNORE` on that key is what enforces it. A second call for the
 * same attempt (a retry in the same process, a duplicate request, a restart) finds the row and follows it instead.
 *
 * Kept in the app's `_meta` table beside the ledger. Never stored: the key, a reference image, the prompt (the ledger's
 * request snapshot has it).
 */

export type FalReceiptStatus = "submitting" | "accepted" | "success" | "failed" | "unknown";

export interface FalReceipt {
  readonly schema: "imggen2.fal-receipt/1";
  readonly attemptId: string;
  readonly jobRequestId: string;
  readonly modelId: string;
  readonly endpointId: string;
  /** Names the request without holding its images (see payload.ts). */
  readonly fingerprint: string;
  /** Wall-clock ms of the POST; the 30-day record window counts from it. */
  readonly submittedAt: number;
  readonly ownerPid: number;
  readonly ownerStartedAt?: number | undefined;
  readonly lifecycleSeconds: number;
  readonly context: FalSidecarContext;
  status: FalReceiptStatus;
  requestId?: string;
  statusUrl?: string;
  responseUrl?: string;
  cancelUrl?: string;
  urlsDerived?: boolean;
  /** The first time the request was seen COMPLETED; the files' lifecycle counts from here (later than the truth, so never early). */
  firstCompletedAt?: number;
  billableUnits?: string;
  /** The facts of the first (base) image; a request with several results states how many in `imageCount`, and the ledger's extra results name the other files. */
  facts?: FalResultFacts;
  /** How many images the result held and were downloaded. Absent means one (every receipt written before a layer decomposition existed). */
  imageCount?: number;
  failure?: { code: string; errorType?: string; charge: FalCharge };
  /** The user stopped waiting. An automatic restart does not look this request up; the user's own "look again" does. */
  canceled?: boolean;
  cancel?: { at: number; code: string; lastState: string | null };
  savedFilename?: string;
  downloadedSha256?: string;
}

/** A field set to `undefined` is removed from the receipt. */
export type FalReceiptPatch = { [K in keyof Omit<FalReceipt, "schema" | "attemptId">]?: FalReceipt[K] | undefined };

export interface FalReceiptStore {
  read(attemptId: string): FalReceipt | null;
  /** False when the attempt already has a receipt: the POST was (or is being) made. */
  reserve(receipt: FalReceipt): boolean;
  update(attemptId: string, patch: FalReceiptPatch): FalReceipt | null;
  list(): FalReceipt[];
  /** Attempts of this exact request (by fingerprint) that fal ended in failure with a charge that is possible or not known, submitted at or after `since`. */
  countChargeableFailures(fingerprint: string, since: number): number;
}

const PREFIX = "provider.fal.attempt.";

export function createDbFalReceiptStore(database?: Database.Database): FalReceiptStore {
  const db = () => database ?? getDb();
  const key = (attemptId: string) => PREFIX + attemptId;
  const parse = (value: string) => JSON.parse(value) as FalReceipt;
  return {
    read(attemptId) {
      const row = db().prepare("SELECT value FROM _meta WHERE key = ?").get(key(attemptId)) as { value: string } | undefined;
      return row ? parse(row.value) : null;
    },
    reserve(receipt) {
      return db().prepare("INSERT OR IGNORE INTO _meta(key, value) VALUES (?, ?)").run(key(receipt.attemptId), JSON.stringify(receipt)).changes === 1;
    },
    update(attemptId, patch) {
      return db().transaction(() => {
        const row = db().prepare("SELECT value FROM _meta WHERE key = ?").get(key(attemptId)) as { value: string } | undefined;
        if (!row) return null;
        const next: Record<string, unknown> = { ...parse(row.value) };
        for (const [field, value] of Object.entries(patch)) {
          if (value === undefined) delete next[field]; else next[field] = value;
        }
        db().prepare("UPDATE _meta SET value = ? WHERE key = ?").run(JSON.stringify(next), key(attemptId));
        return next as unknown as FalReceipt;
      })();
    },
    list() {
      const rows = db().prepare("SELECT value FROM _meta WHERE key LIKE ?").all(`${PREFIX}%`) as Array<{ value: string }>;
      return rows.map((row) => parse(row.value));
    },
    countChargeableFailures(fingerprint, since) {
      const row = db().prepare(`SELECT COUNT(*) AS n FROM _meta WHERE key LIKE ? AND json_extract(value, '$.fingerprint') = ?
        AND json_extract(value, '$.status') = 'failed' AND json_extract(value, '$.failure.charge') IN ('possible', 'unknown')
        AND json_extract(value, '$.submittedAt') >= ?`).get(`${PREFIX}%`, fingerprint, since) as { n: number };
      return row.n;
    },
  };
}

/** The request's queue address, when the receipt got as far as having one. */
export function refOfReceipt(receipt: FalReceipt): FalRef | null {
  if (!receipt.requestId || !receipt.statusUrl || !receipt.responseUrl || !receipt.cancelUrl) return null;
  return { endpointId: receipt.endpointId, requestId: receipt.requestId, statusUrl: receipt.statusUrl, responseUrl: receipt.responseUrl, cancelUrl: receipt.cancelUrl };
}

/** The result is stored and the ledger says succeeded; failing to note it on the receipt must not turn that into an error. */
export function noteFalSaved(attemptId: string, filename: string, sha256: string | null): void {
  try {
    createDbFalReceiptStore().update(attemptId, { status: "success", savedFilename: filename, ...(sha256 ? { downloadedSha256: sha256 } : {}) });
  } catch (error) {
    logError("fal", "saved_mark_failed", error, { attemptId });
  }
}
