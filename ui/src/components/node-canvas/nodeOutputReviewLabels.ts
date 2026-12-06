import type { StepEstimate } from "../../../../shared/run/plan";
import type { AttemptState, StepState } from "../../../../shared/run/states";
import type { StepView } from "../../../../shared/run/view";
import { laneLabelOf } from "../../lib/laneRows";
import { nodeModelLabel } from "../../lib/nodeModelLabel";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function qualityLabel(value: string | null, t: Translate): string | null {
  switch (value) {
    case "auto": return t("quality.autoLabel");
    case "low": return t("quality.lowLabel");
    case "medium": return t("quality.mediumLabel");
    case "high": return t("quality.highLabel");
    case "xhigh": return t("quality.xhighLabel");
    case "max": return t("quality.maxLabel");
    default: return null;
  }
}

/** The recorded request as labelled rows; a value this list has no words for is left out, never shown raw. */
export function settingRows(settings: Readonly<Record<string, unknown>> | null | undefined, t: Translate): string[] {
  if (!settings) return [];
  const provider = text(settings.provider);
  const format = text(settings.format);
  const rows: readonly (readonly [string, string | null])[] = [
    [t("nodeOutputReview.fieldPrompt"), text(settings.prompt)],
    [t("nodeOutputReview.fieldProvider"), provider ? laneLabelOf(provider, t, false) : null],
    [t("nodeOutputReview.fieldModel"), nodeModelLabel(t, provider, text(settings.model))],
    [t("nodeOutputReview.fieldSize"), text(settings.size)],
    [t("nodeOutputReview.fieldQuality"), qualityLabel(text(settings.quality), t)],
    [t("nodeOutputReview.fieldFormat"), format && /^(png|jpe?g|webp)$/i.test(format) ? format.toUpperCase() : null],
  ];
  return rows.flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));
}

/** The source of an estimate is internal bookkeeping: the reader gets the amount and what it is counted in. */
export function costLabel(estimate: StepEstimate | null | undefined, t: Translate): string {
  if (estimate?.amount == null) return t("nodeOutputReview.unavailable");
  switch (estimate.unit) {
    case "images": return t("nodeRun.estimateImages", { n: estimate.amount });
    case "credits": return t("nodeRun.estimateCredits", { n: estimate.amount });
    case "text": return t("nodeOutputReview.costText", { n: estimate.amount });
    default: return t("nodeOutputReview.unavailable");
  }
}

/** Upstream steps are named by internal ids, so only how many there are is shown. */
export function inputsLabel(step: StepView | null | undefined, t: Translate): string {
  if (!step) return t("nodeOutputReview.unavailable");
  return step.dependsOn.length ? t("nodeOutputReview.inputCount", { n: step.dependsOn.length }) : t("nodeOutputReview.noInputs");
}

export function settlementLabel(state: AttemptState | StepState | null | undefined, t: Translate): string {
  switch (state) {
    case "planned": return t("nodeOutputReview.settlePlanned");
    case "submitting": return t("nodeOutputReview.settleSubmitting");
    case "accepted": return t("nodeOutputReview.settleAccepted");
    case "awaiting_user": return t("nodeOutputReview.settleAwaitingUser");
    case "succeeded": return t("nodeOutputReview.settleSucceeded");
    case "failed": return t("nodeOutputReview.settleFailed");
    case "unknown": return t("nodeOutputReview.doubt");
    case "canceled": return t("nodeOutputReview.settleCanceled");
    case "skipped": return t("nodeOutputReview.settleSkipped");
    default: return t("nodeOutputReview.unavailable");
  }
}
