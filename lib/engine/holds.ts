import type Database from "better-sqlite3";
import { chainTips, findIntentHolds, findIntentInProgress, findNodeHold, findOpenSupersedersOfAttempts, type NodeHold } from "./ledger.js";

/**
 * What stands in the way of a new provider call for one step - the one place that says it, for the graph runs, the form and the
 * node route alike (the classic routes keep their own, because a request there is several calls).
 *
 * Two things hold a step back:
 *   - the node's own: the node is being worked on, or its last attempt is in doubt (nobody knows whether it was billed);
 *   - the wish's: an attempt in doubt, of any surface in the same scope, that asked for exactly this (see findIntentHolds).
 *
 * Work in progress on the node refuses the step (`busy`); for a step with no node, work in progress on the same wish does. Attempts in doubt refuse it (`uncertain`) unless the user names one of
 * them: that is the explicit "generate anew", which accepts one more call for the whole wish and is accepted once - while that
 * call is running, naming the same attempt again is refused (`busy`). Only the newest attempt of a chain of such decisions can be
 * named (an older one was already decided over), and two doubts that are not in one chain have to be looked at again first. The
 * doubts the user did not name stay in the ledger and stop holding the wish as soon as it is fulfilled.
 */

export type StepHoldVerdict =
  | { readonly kind: "free"; readonly supersedes: string | null }
  | { readonly kind: "busy"; readonly hold: NodeHold }
  | { readonly kind: "uncertain"; readonly hold: NodeHold; readonly holds: readonly NodeHold[] };

export interface StepHoldQuery {
  /** The saved session (or the sessionless scope) the node lives in, and the node; null for a step with no node to lock on. */
  readonly node: { readonly scope: string; readonly nodeId: string } | null;
  /** The scope the wish is held in, and its hash; null while the wish is not known yet. */
  readonly intent: { readonly scope: string; readonly hash: string } | null;
  readonly supersedesAttemptId: string | undefined;
  /**
   * The same wish, while one is working, waits (a form: it has no node whose own attempt would lock it). Off for a direct call of the
   * node route, which has never serialized identical requests.
   */
  readonly serializeWish?: boolean | undefined;
}

/** True when the doubts form one chain and `named` is its newest attempt: the one decision that releases a wish. */
function namesTheOnlyTip(tips: readonly NodeHold[], named: string | null | undefined): boolean {
  return Boolean(named) && tips.length === 1 && tips[0]!.attemptId === named;
}

/**
 * The check made again just before an image step is sent, when its wish became final only now (it read an image an earlier step of
 * the run produced). `named` is the attempt the run was submitted to generate anew over, as its own attempt records it. Returns the
 * doubts that still hold the wish, or an empty list when the step may go. A doubt of `ownRunId` itself is not counted: the run's
 * executor already decides what a doubt among its own steps stops (lib/engine/runExecutor.ts), and a sibling variant of the same
 * wish in the same run is not an earlier request of it.
 */
export function holdsOfFinalIntent(db: Database.Database, scope: string, intentHash: string, named: string | null, ownRunId?: string): NodeHold[] {
  const tips = chainTips(db, findIntentHolds(db, scope, intentHash).filter((hold) => hold.runId !== ownRunId));
  return tips.length === 0 || namesTheOnlyTip(tips, named) ? [] : tips;
}

export function judgeStepHolds(db: Database.Database, query: StepHoldQuery): StepHoldVerdict {
  const own = query.node ? findNodeHold(db, query.node.scope, query.node.nodeId) : null;
  if (own?.kind === "in-progress") return { kind: "busy", hold: own };
  // A step with no node to lock on (a form) is kept from going twice by its wish: the same values, while one is working, wait.
  if (query.serializeWish && !query.node && query.intent) {
    const working = findIntentInProgress(db, query.intent.scope, query.intent.hash);
    if (working) return { kind: "busy", hold: working };
  }
  const doubts = new Map<string, NodeHold>();
  if (own) doubts.set(own.attemptId, own);
  if (query.intent) for (const hold of findIntentHolds(db, query.intent.scope, query.intent.hash)) doubts.set(hold.attemptId, hold);
  if (doubts.size === 0) return { kind: "free", supersedes: null };
  // The decision is made over the newest attempt of a chain of "generate anew"s: naming an older one that a later attempt already
  // replaced is not a decision about the doubt that is open now. Doubts that are not in one chain are separate questions; one
  // call replaces one of them, so the user looks at them again first (as the classic routes require).
  const tips = chainTips(db, [...doubts.values()]);
  const named = query.supersedesAttemptId;
  if (!named || !namesTheOnlyTip(tips, named)) return { kind: "uncertain", hold: tips[0] ?? [...doubts.values()][0]!, holds: tips.length ? tips : [...doubts.values()] };
  const running = findOpenSupersedersOfAttempts(db, [named]);
  if (running.length > 0) return { kind: "busy", hold: running[0]! };
  return { kind: "free", supersedes: named };
}
