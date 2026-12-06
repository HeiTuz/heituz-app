import type Database from "better-sqlite3";
import { getAttempt, transitionAttempt } from "./ledger.js";
import { newBatchId, type AttemptPatch, type AttemptRecord } from "./records.js";

/**
 * A batch request: ONE provider request (an image call with `n: k`) that stands for k attempts. The attempts stay ordinary
 * ledger rows (one step and one attempt per image, so holds, views and the evidence rules are unchanged); the batch only
 * links them, in order, and settles them together from the one outcome the request had.
 *
 * What the single request's outcome means for the k attempts is decided here, not by whoever sent it:
 *  - it returned j images, j < k: the first j attempts succeeded, the other k - j `failed` with BATCH_SHORT (the provider
 *    answered and said it made fewer; nothing is owed for what it did not make). j = 0 is the same rule.
 *  - it ended ambiguously (a dropped connection, a timeout after sending): k attempts `unknown`. One request may have been
 *    billed for all k or for none, and nothing tells which images, so no attempt may be called failed (decision 17).
 *  - the provider rejected it with a 4xx: k attempts `failed`. A refusal produced nothing.
 *
 * Nothing here talks to a provider or to the lane; it is the ledger half of the work only.
 */

export const BATCH_SHORT_CODE = "BATCH_SHORT";

export class LedgerBatchError extends Error {
  constructor(readonly code: "BATCH_INVALID" | "BATCH_NOT_FOUND" | "BATCH_NOT_PLANNED", message: string) { super(message); }
}

export interface BatchRecord {
  readonly id: string;
  readonly runId: string;
  readonly size: number;
  /** The linked attempts in order: the i-th image of the response belongs to the i-th attempt. */
  readonly attemptIds: readonly string[];
  readonly createdAt: number;
}

export type BatchOutcome =
  /** The request answered with these images (the first `images.length` attempts succeed). Each carries the verified result columns. */
  | { readonly kind: "images"; readonly images: readonly AttemptPatch[] }
  /** The request ended without a definite answer. */
  | { readonly kind: "ambiguous"; readonly code: string; readonly reason: string }
  /** The provider refused the request with this 4xx status. */
  | { readonly kind: "rejected"; readonly status: number; readonly code: string; readonly reason: string };

const IN_FLIGHT = ["submitting", "accepted"] as const;
const clip = (text: string) => (text.length > 500 ? `${text.slice(0, 500)}...` : text);

interface BatchRow { id: string; run_id: string; size: number; created_at: number }

function toBatch(db: Database.Database, row: BatchRow): BatchRecord {
  const members = db.prepare("SELECT attempt_id AS id FROM attempt_batch_members WHERE batch_id = ? ORDER BY position")
    .all(row.id) as Array<{ id: string }>;
  return { id: row.id, runId: row.run_id, size: row.size, attemptIds: members.map((member) => member.id), createdAt: row.created_at };
}

export function getBatch(db: Database.Database, batchId: string): BatchRecord | null {
  const row = db.prepare("SELECT * FROM attempt_batches WHERE id = ?").get(batchId) as BatchRow | undefined;
  return row ? toBatch(db, row) : null;
}

/** The batch an attempt belongs to, or null for an attempt that is its own request. */
export function batchOfAttempt(db: Database.Database, attemptId: string): BatchRecord | null {
  const row = db.prepare(`SELECT b.* FROM attempt_batches b JOIN attempt_batch_members m ON m.batch_id = b.id WHERE m.attempt_id = ?`)
    .get(attemptId) as BatchRow | undefined;
  return row ? toBatch(db, row) : null;
}

/**
 * Links planned attempts of one run into a batch, in the order given. An attempt is in at most one batch. Refuses (and writes
 * nothing) when an id is unknown, repeated, in another run, no longer planned, or already in a batch.
 */
export function openBatch(db: Database.Database, input: { readonly attemptIds: readonly string[]; readonly batchId?: string; readonly now?: number }): BatchRecord {
  const now = input.now ?? Date.now();
  const batchId = input.batchId ?? newBatchId();
  return db.transaction(() => {
    const attempts = input.attemptIds.map((id) => getAttempt(db, id));
    if (attempts.length === 0 || new Set(input.attemptIds).size !== attempts.length || attempts.some((attempt) => attempt === null)) {
      throw new LedgerBatchError("BATCH_INVALID", "a batch needs one or more distinct attempts that exist");
    }
    const members = attempts as AttemptRecord[];
    if (members.some((attempt) => attempt.runId !== members[0]!.runId)) throw new LedgerBatchError("BATCH_INVALID", "the attempts of a batch belong to one run");
    if (members.some((attempt) => attempt.status !== "planned")) throw new LedgerBatchError("BATCH_NOT_PLANNED", "only planned attempts can be linked into a batch");
    if (members.some((attempt) => batchOfAttempt(db, attempt.id) !== null)) throw new LedgerBatchError("BATCH_INVALID", "an attempt is in at most one batch");
    db.prepare("INSERT INTO attempt_batches (id, run_id, size, created_at) VALUES (?, ?, ?, ?)").run(batchId, members[0]!.runId, members.length, now);
    const link = db.prepare("INSERT INTO attempt_batch_members (attempt_id, batch_id, position) VALUES (?, ?, ?)");
    members.forEach((attempt, position) => link.run(attempt.id, batchId, position));
    return getBatch(db, batchId)!;
  }).immediate();
}

function requireBatch(db: Database.Database, batchId: string): BatchRecord {
  const batch = getBatch(db, batchId);
  if (!batch) throw new LedgerBatchError("BATCH_NOT_FOUND", `no batch ${batchId}`);
  return batch;
}

/**
 * planned -> submitting for every attempt of the batch, in one transaction, committed before the request's first byte leaves.
 * All or none: if one attempt is no longer planned nothing moves and the request must not be sent.
 */
export function beginBatch(db: Database.Database, batchId: string, now = Date.now()): AttemptRecord[] {
  const batch = requireBatch(db, batchId);
  return db.transaction(() => batch.attemptIds.map((attemptId) => {
    const moved = transitionAttempt(db, { attemptId, from: "planned", to: "submitting", now });
    if (!moved) throw new LedgerBatchError("BATCH_NOT_PLANNED", `attempt ${attemptId} of batch ${batchId} is no longer planned`);
    return moved;
  })).immediate();
}

function patchesFor(batch: BatchRecord, outcome: BatchOutcome): Array<{ to: "succeeded" | "failed" | "unknown"; patch: AttemptPatch }> {
  if (outcome.kind === "ambiguous") {
    return batch.attemptIds.map(() => ({ to: "unknown" as const, patch: { reasonCode: outcome.code, reason: clip(outcome.reason), stage: "settled" } }));
  }
  if (outcome.kind === "rejected") {
    if (!Number.isInteger(outcome.status) || outcome.status < 400 || outcome.status > 499) {
      throw new LedgerBatchError("BATCH_INVALID", `a rejection is a 4xx status, not ${outcome.status}`);
    }
    return batch.attemptIds.map(() => ({ to: "failed" as const, patch: { reasonCode: outcome.code, reason: clip(outcome.reason), stage: "settled" } }));
  }
  const { images } = outcome;
  if (images.length > batch.size) throw new LedgerBatchError("BATCH_INVALID", `${images.length} images for a batch of ${batch.size}`);
  if (images.some((image) => !image.resultFilename || !image.resultSha256)) throw new LedgerBatchError("BATCH_INVALID", "a succeeded image carries its verified file name and sha256");
  return batch.attemptIds.map((_, index) => index < images.length
    ? { to: "succeeded" as const, patch: { stage: "settled", ...images[index]! } }
    : shortPatch(images.length, batch.size));
}

function shortPatch(delivered: number, size: number) {
  return { to: "failed" as const, patch: { reasonCode: BATCH_SHORT_CODE, stage: "batch-short",
    reason: `The response carried ${delivered} of ${size} images; this one was not delivered` } };
}

/**
 * The short half of `settleBatch` for a lane that stores each delivered image through its own attempt's commit (the attempts that got
 * an image are already succeeded, or are being committed, by then): fails the in-flight attempts after the first `delivered` ones with
 * BATCH_SHORT and leaves the first `delivered` untouched. Returns the attempts it covered (those after the first `delivered`), in order.
 */
export function settleBatchShort(db: Database.Database, batchId: string, delivered: number, now = Date.now()): AttemptRecord[] {
  const batch = requireBatch(db, batchId);
  if (!Number.isInteger(delivered) || delivered < 0 || delivered > batch.size) throw new LedgerBatchError("BATCH_INVALID", `${delivered} images for a batch of ${batch.size}`);
  const { to, patch } = shortPatch(delivered, batch.size);
  return db.transaction(() => batch.attemptIds.slice(delivered).map((attemptId) =>
    transitionAttempt(db, { attemptId, from: IN_FLIGHT, to, patch, now }) ?? getAttempt(db, attemptId)!)).immediate();
}

/**
 * Settles every in-flight (submitting or accepted) attempt of the batch from the one outcome of its request, in one
 * transaction, and returns all k attempts in order as they stand afterwards. Compare-and-set like `transitionAttempt`: an
 * attempt that something else already moved is left as it is, so settling twice changes nothing the second time.
 * Throws before writing anything when the outcome is not one of the three the rules cover.
 *
 * Contract for the caller (the lane wiring, S10b):
 *  - A throw (BATCH_INVALID) means the request may already be out and nothing was written, so the attempts are still
 *    `submitting`. The caller must catch it and settle the same batch with `{ kind: "ambiguous" }` (never resend the request).
 *  - An attempt another writer already moved is skipped, and the image that was meant for it is not stored anywhere by this
 *    function. The returned list shows it: an entry whose status is not the one the outcome decided (or whose
 *    `resultSha256` is not the image's) was skipped. The caller must keep that image's bytes (received/recovery folder),
 *    because the request was billed for it.
 */
export function settleBatch(db: Database.Database, batchId: string, outcome: BatchOutcome, now = Date.now()): AttemptRecord[] {
  const batch = requireBatch(db, batchId);
  const decided = patchesFor(batch, outcome);
  return db.transaction(() => batch.attemptIds.map((attemptId, index) => {
    const { to, patch } = decided[index]!;
    return transitionAttempt(db, { attemptId, from: IN_FLIGHT, to, patch, now }) ?? getAttempt(db, attemptId)!;
  })).immediate();
}
