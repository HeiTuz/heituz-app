import type { PlanDialogModel } from "./runPlanDialogModel";

/**
 * The one-line summary next to the run button: what the plan will send, in the same order every time (images, text,
 * credits, review steps). A plan with nothing to send says so rather than showing an empty line.
 */

export type PlanSummaryKey = "runPlan.summaryImages" | "runPlan.summaryText" | "runPlan.summaryCredits" | "runPlan.summaryCreditsProvisional" | "runPlan.summaryReview";

export type PlanSummaryPart = { readonly key: PlanSummaryKey; readonly n: number };

/**
 * Image calls: the images a subscription step asks for, plus one for every image step priced otherwise (credits, or no price):
 * the plan gives such a step its cost, not its image count.
 */
function imageCalls(model: PlanDialogModel): number {
  const otherwise = model.rows.filter((row) => row.action === "run" && row.kind === "image" && row.estimate?.kind !== "images").length;
  return model.totals.images + otherwise;
}

/** The plan's numbers as parts, in a fixed order. A kind the plan does not use is left out entirely. */
export function planSummaryParts(model: PlanDialogModel): PlanSummaryPart[] {
  const parts: PlanSummaryPart[] = [];
  const images = imageCalls(model);
  if (images > 0) parts.push({ key: "runPlan.summaryImages", n: images });
  if (model.totals.text > 0) parts.push({ key: "runPlan.summaryText", n: model.totals.text });
  // A provisional price is an estimate (the real bill can be higher), and the line says so as the totals do.
  if (model.totals.credits > 0) parts.push({ key: model.provisional ? "runPlan.summaryCreditsProvisional" : "runPlan.summaryCredits", n: model.totals.credits });
  const review = model.rows.filter((row) => row.action === "run" && row.kind === "review").length;
  if (review > 0) parts.push({ key: "runPlan.summaryReview", n: review });
  return parts;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Each part is translated through a literal key (never a key built at run time), joined by the locale's separator. */
export function planSummaryText(t: Translate, model: PlanDialogModel): string {
  const parts = planSummaryParts(model);
  if (parts.length === 0) return t("runPlan.summaryNone");
  return parts
    .map((part) => {
      switch (part.key) {
        case "runPlan.summaryImages": return t("runPlan.summaryImages", { n: part.n });
        case "runPlan.summaryText": return t("runPlan.summaryText", { n: part.n });
        case "runPlan.summaryCredits": return t("runPlan.summaryCredits", { n: part.n });
        case "runPlan.summaryCreditsProvisional": return t("runPlan.summaryCreditsProvisional", { n: part.n });
        case "runPlan.summaryReview": return t("runPlan.summaryReview", { n: part.n });
      }
    })
    .join(t("runPlan.summarySeparator"));
}
