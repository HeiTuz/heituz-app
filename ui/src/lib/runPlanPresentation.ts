import type { PlanDialogModel } from "./runPlanDialogModel";

/**
 * How the plan dialog is drawn for a plan: `compact` is the short confirmation of one credit price (a title and a button that say the
 * amount, the balance before and after, the table folded away); `full` is the dialog that lists every step. It is a property of the plan
 * alone, decided here once, and it changes only the drawing: what a yes sends back (`planOutcome`) is the same for both, so the short form
 * can never confirm something the full one would not (invariant I1).
 *
 * Compact needs all of: not a run on the canvas graph (that has its own warnings and a table the user reads), exactly one step that is
 * billed in credits, no other step that is not the prompt-refining text step (`mpw`, the user's own account and no price), a firm price
 * (a provisional one is only a start and is never confirmed in one short line), and nothing reused, left alone, held, in review or without
 * a price.
 */
export type PlanPresentation = "compact" | "full";

type PresentationInput = Pick<PlanDialogModel, "lead" | "rows" | "counts" | "totals" | "provisional">;

export function presentationOf(plan: PresentationInput): PlanPresentation {
  if (plan.lead !== null || plan.provisional) return "full";
  const { run, reuse, unchanged, held } = plan.counts;
  if (reuse > 0 || unchanged > 0 || held > 0 || plan.totals.unavailable > 0 || run === 0) return "full";
  const running = plan.rows.filter((row) => row.action === "run");
  if (running.some((row) => row.kind === "review" || row.estimate?.kind === "unavailable" || row.estimate?.provisional)) return "full";
  const credit = running.filter((row) => row.lane?.billing === "credits");
  const others = running.filter((row) => row.lane?.billing !== "credits");
  return credit.length === 1 && others.every((row) => row.kind === "mpw") ? "compact" : "full";
}
