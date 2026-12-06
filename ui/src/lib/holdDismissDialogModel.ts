import type { HoldDismissPreview } from "../../../shared/run/holdDismissal";

/**
 * What the "remove from the list" dialog is asked to show, as plain data. The dialog turns it into words. Everything in it comes from the
 * server's dry run (what a dismissal would cover), so what the user agrees to is exactly what is written.
 */

const PROMPT_LIMIT = 200;

export type DismissCost = "subscription" | "credits" | "mixed" | "unknown";

export interface DismissDialogModel {
  readonly variant: "dismiss";
  /** How many requests the dismissal covers (the ones the user pressed plus the ones that are the same question). */
  readonly count: number;
  /** How many rows the user asked to remove (one for a row, several for "remove all"). */
  readonly requested: number;
  /** Other images of the same request, and earlier requests this one was a "generate anew" over, that are covered too. */
  readonly siblings: number;
  readonly earlier: number;
  /** Of the same request but being worked on right now: not covered. */
  readonly busy: number;
  /** Covered requests that "check again" could still settle: worth trying first. */
  readonly reconcilable: number;
  /** Rows of "remove all" that were left out (being checked right now). */
  readonly skipped: number;
  /** Other requests for the same thing in doubt that stay on the list. */
  readonly otherHolds: number;
  /** What the covered requests are paid with, as one word for the dialog's cost line. */
  readonly cost: DismissCost;
  /** The request the dialog names: the newest of the ones the user asked for. */
  readonly prompt: string;
  readonly provider: string;
  readonly model: string;
  readonly createdAt: number | null;
  /** Exactly the attempts that will be written: what the write names as the set the user was shown. */
  readonly attemptIds: readonly string[];
}

function costOf(billings: readonly string[]): DismissCost {
  const kinds = new Set(billings.filter((billing) => billing === "subscription" || billing === "credits"));
  if (kinds.size === 0) return "unknown";
  if (kinds.size > 1) return "mixed";
  return kinds.has("credits") ? "credits" : "subscription";
}

export function dismissDialogModel(preview: HoldDismissPreview, options: { readonly requested: number; readonly skipped?: number }): DismissDialogModel {
  const named = preview.closure.filter((member) => member.role === "named");
  const lead = (named.length > 0 ? named : preview.closure).reduce((best, member) => (member.createdAt >= best.createdAt ? member : best));
  return {
    variant: "dismiss", count: preview.closure.length, requested: options.requested,
    siblings: preview.closure.filter((member) => member.role === "sibling").length,
    earlier: preview.closure.filter((member) => member.role === "earlier").length,
    busy: preview.busy.length, reconcilable: preview.closure.filter((member) => member.reconcilable).length, skipped: options.skipped ?? 0,
    otherHolds: preview.otherHoldsOfIntent, cost: costOf(preview.closure.map((member) => member.billing)),
    prompt: (lead.prompt ?? "").slice(0, PROMPT_LIMIT), provider: lead.provider, model: lead.model, createdAt: lead.createdAt,
    attemptIds: preview.closure.map((member) => member.attemptId),
  };
}
