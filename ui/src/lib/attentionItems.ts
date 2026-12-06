import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { HoldRowSubject } from "../components/hold/HoldRow";
import { useAppStore } from "../store/useAppStore";
import type { GraphNode } from "../store/storeTypes";
import { useFormRunStore } from "../store/formRunState";
import { anewRunningOf, classicRequestForIntent, type ClassicHold } from "./classicHold";
import type { ReviewSubject } from "./reviewHold";
import type { TemplateHold } from "./templateHolds";

/**
 * Everything that is waiting on the user, in one list: the rail's badge counts it, the home screen shows its first few and the hold
 * sheet lists all of it. Most of it is requests whose outcome is in doubt: the classic requests (from the ledger's hold list), the
 * form's template runs (from its runs) and the nodes of the open graph that the ledger holds (their verbs are the node's own,
 * `reconcileNodeHold` and `generateNodeAnew`). The other kind is a run that waits at a review step for "continue" or "stop".
 */
interface AttentionBase {
  readonly key: string;
  readonly source: "create" | "node";
  /** A "generate anew" over this request is already under way, so only that fact is shown. */
  readonly anewRunning: boolean;
}

/** A request whose outcome is in doubt. `origin` says which request path made it: the verbs go to that path's store actions. */
export interface HoldAttentionItem extends AttentionBase {
  readonly origin: "classic" | "template" | "node";
  readonly hold: HoldRowSubject;
}

/**
 * A run that waits for the user at a review step. A run an app restart canceled while it waited is not listed: it has nothing to
 * answer, so the badge and the lists do not count it, and the step bar above the result is where it says so.
 */
export interface ReviewAttentionItem extends AttentionBase {
  readonly origin: "review";
  readonly review: ReviewSubject;
}

export type AttentionItem = HoldAttentionItem | ReviewAttentionItem;

/** What the sheet and the rail know about a held node: the row's subject, in the words of the node (it keeps no time of its own). */
export function nodeHoldSubjectOf(node: GraphNode, fallbackProvider: string): HoldRowSubject | null {
  const hold = node.data.ledgerHold;
  if (!hold) return null;
  return { attemptId: hold.attemptId, state: hold.state, reconcilable: hold.reconcilable, checking: hold.checking === true,
    reasonCode: hold.reasonCode, prompt: node.data.prompt, provider: node.data.provider ?? fallbackProvider, model: node.data.model ?? "", createdAt: null,
    ...(hold.billing ? { billing: hold.billing } : {}) };
}

export function attentionItemsOf(
  holds: readonly ClassicHold[], templateHolds: readonly TemplateHold[] = [], nodeHolds: readonly HoldRowSubject[] = [], reviews: readonly ReviewSubject[] = [],
): AttentionItem[] {
  return [
    ...holds.map((hold): AttentionItem => ({
      key: hold.attemptId, source: "create", origin: "classic",
      hold: { ...hold, canRerun: classicRequestForIntent(hold.intentKey) !== null },
      anewRunning: anewRunningOf(holds, hold),
    })),
    ...templateHolds.map((entry): AttentionItem => ({ key: entry.hold.attemptId, source: "create", origin: "template", hold: entry.hold, anewRunning: entry.anewRunning })),
    ...nodeHolds.map((hold): AttentionItem => ({ key: hold.attemptId, source: "node", origin: "node", hold, anewRunning: false })),
    ...reviews.map((review): AttentionItem => ({ key: review.key, source: review.source, origin: "review", review, anewRunning: false })),
  ];
}

export function useAttentionItems(): AttentionItem[] {
  const holds = useAppStore((state) => state.classicHolds);
  const templateHolds = useFormRunStore((state) => state.templateHolds);
  const provider = useAppStore((state) => state.provider);
  // Only the held nodes are selected (shallow), so a node that is dragged about does not redraw the rail.
  const heldNodes = useAppStore(useShallow((state) => state.graphNodes.filter((node) => node.data.ledgerHold)));
  const waiting = useFormRunStore((state) => state.reviews);
  return useMemo(
    () => attentionItemsOf(holds, templateHolds, heldNodes.flatMap((node) => nodeHoldSubjectOf(node, provider) ?? []), waiting),
    [holds, templateHolds, heldNodes, provider, waiting],
  );
}
