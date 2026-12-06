import { z } from "zod";
import { HOLD_DISMISS_MAX_ATTEMPTS, HOLD_DISMISS_MAX_CLOSURE } from "./holdDismissLimits.js";

/**
 * "Remove from the list of things to check" (확인 필요 목록에서 지우기): the API contract of a hold dismissal, shared by the server and the app.
 *
 * What a dismissal is: the user's decision that a request whose outcome is not known no longer needs an answer. It is a record of its own
 * in the ledger (schema 8); the attempt keeps its state, and a result that turns up later is still stored. What it changes is what stops
 * a new call: the dismissed attempt no longer holds its node or its wish. What it does not do: refund anything, cancel anything at the
 * provider, or attach a late result to the screen that asked.
 */

/** Where in the app the decision was made. Kept with the record. */
export const HOLD_DISMISS_ORIGINS = ["center", "notice", "home", "node", "api"] as const;
export type HoldDismissOrigin = typeof HOLD_DISMISS_ORIGINS[number];

const AttemptIdSchema = z.string().regex(/^att_[A-Za-z0-9_-]{1,64}$/);

export const HoldDismissRequestSchema = z.object({
  /** The attempts the user was shown (a row of the list names one). The server adds the ones that are the same question; see `closure`. */
  attemptIds: z.array(AttemptIdSchema).min(1).max(HOLD_DISMISS_MAX_ATTEMPTS).refine((ids) => new Set(ids).size === ids.length, "an attempt is named once"),
  /** Only compute what would be dismissed. Nothing is written. */
  dryRun: z.boolean().optional(),
  /**
   * What the user was shown as the set to dismiss (the `closure` of the dry run). The write goes ahead only when what the server would
   * dismiss now is inside it; anything else answers 409 HOLD_CHANGED and writes nothing: an attempt the user did not see is never dismissed.
   */
  expectedAttemptIds: z.array(AttemptIdSchema).max(HOLD_DISMISS_MAX_CLOSURE).optional(),
  origin: z.enum(HOLD_DISMISS_ORIGINS).optional(),
}).strict();
export type HoldDismissRequest = z.infer<typeof HoldDismissRequestSchema>;

export const HoldRestoreRequestSchema = z.object({
  decisionId: z.string().regex(/^hdd_[A-Za-z0-9_-]{1,64}$/),
}).strict();
export type HoldRestoreRequest = z.infer<typeof HoldRestoreRequestSchema>;

/** Why an attempt is in the set that a dismissal covers: asked for, another image of the same request, or an earlier attempt this one was a "generate anew" over. */
export type DismissRole = "named" | "sibling" | "earlier";

export interface HoldDismissMember {
  readonly attemptId: string;
  readonly role: DismissRole;
  readonly runId: string;
  readonly requestId: string;
  readonly state: string;
  readonly stage: string | null;
  /** "Check again" could still change what is known: if true, checking again comes before dismissing. */
  readonly reconcilable: boolean;
  readonly reasonCode: string | null;
  readonly provider: string;
  readonly model: string;
  /** What the attempt is paid with ("subscription", "credits", "dev"): what the request may already have cost. */
  readonly billing: string;
  readonly createdAt: number;
  readonly source: "graph" | "template" | "direct";
  readonly surface: string | null;
  readonly prompt: string | null;
}

export interface HoldDismissPreview {
  readonly dryRun: true;
  /** Everything a dismissal of the named attempts covers. */
  readonly closure: readonly HoldDismissMember[];
  /** Attempts of the same request that are being worked on right now: they are not dismissed, and if they end in doubt they show up again. */
  readonly busy: ReadonlyArray<{ readonly attemptId: string; readonly state: string; readonly stage: string | null }>;
  /** Named attempts that already ended with a result or a failure: there is nothing to dismiss. */
  readonly settled: readonly string[];
  readonly alreadyDismissed: readonly string[];
  /** Other requests for the same thing that are in doubt too and stay on the list: they keep holding it. */
  readonly otherHoldsOfIntent: number;
}

export interface HoldDismissResult {
  readonly dryRun?: false;
  /** The one press of the user; null when there was nothing to dismiss. `restore` takes it. */
  readonly decisionId: string | null;
  readonly dismissed: readonly string[];
  readonly settled: readonly string[];
  readonly alreadyDismissed: readonly string[];
}

export interface HoldRestoreResult {
  readonly decisionId: string;
  readonly restored: readonly string[];
  /** The restored attempts that are in doubt again (one that was settled in the meantime is restored but holds nothing). */
  readonly holds: readonly string[];
  readonly alreadyRestored: boolean;
}

export type HoldDismissErrorCode =
  | "HOLD_DISMISS_INVALID" | "ATTEMPT_NOT_FOUND" | "HOLD_NOT_UNCERTAIN" | "HOLD_CHANGED" | "HOLD_DISMISS_FAILED" | "HOLD_DISMISS_CLOSURE_TOO_LARGE"
  | "HOLD_RESTORE_INVALID" | "DISMISSAL_NOT_FOUND" | "HOLD_RESTORE_SUPERSEDED" | "HOLD_RESTORE_FAILED";
