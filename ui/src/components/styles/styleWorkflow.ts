import { FAL_SEEDREAM55_NODE_MODEL } from "../../../../shared/workflow/legacyKieSeedream";
import { t } from "../../i18n";
import { getRunByRequestId, postRunCancel, type RunPlanView, type RunView } from "../../lib/api-runs";
import { planTemplateRun, submitTemplateRun, type TemplateSubmission } from "../../lib/api-template-runs";
import { BASIC_IMAGE_TEMPLATE, FORM_NODES } from "../../lib/basicImageForm";
import { askPlanConfirm } from "../../lib/confirmQueue";
import { IS_DEV_UI } from "../../lib/devMode";
import { settingsRowsOf } from "../../lib/formFieldLabel";
import { runIsMoving, stepOutcome } from "../../lib/nodeRunPlan";
import { planDialogModel } from "../../lib/runPlanDialogModel";
import type { GenerateItem, GenerateRequest } from "../../types";

export const usesStyleWorkflow = (selection: { provider: string; imageModel: string }): boolean =>
  IS_DEV_UI && selection.provider === "fal" && selection.imageModel === FAL_SEEDREAM55_NODE_MODEL;

const CHECK_INTERVAL_MS = 1_000;
const CHECK_TIMEOUT_MS = 2 * 60 * 60_000;

function styleResult(run: RunView, request: GenerateRequest): GenerateItem {
  const step = run.steps.find((entry) => entry.nodeId === FORM_NODES.image);
  const attempt = step?.attempts.at(-1);
  const filename = attempt?.result?.filename;
  if (run.state === "succeeded" && filename) {
    const url = `/generated/${encodeURIComponent(filename)}`;
    return { image: url, url, filename, prompt: request.prompt, requestId: run.requestId, provider: request.provider,
      model: request.model ?? null, size: request.size, createdAt: attempt.finishedAt ?? Date.now() };
  }
  if (run.steps.some((entry) => stepOutcome(entry) === "doubt")) throw uncertainStyleRun();
  const reasonCode = attempt?.reasonCode ?? step?.reasonCode;
  throw Object.assign(new Error(attempt?.reason ?? step?.reason ?? t("styles.failed")), { code: reasonCode });
}

const uncertainStyleRun = () => Object.assign(new Error(t("styles.canceledInDoubt")), { code: "CANCELED_AFTER_SUBMIT" });

async function followStyleRun(requestId: string, request: GenerateRequest, signal: AbortSignal): Promise<GenerateItem | null> {
  const deadline = Date.now() + CHECK_TIMEOUT_MS;
  let cancelAsked = false;
  while (Date.now() < deadline) {
    if (signal.aborted && !cancelAsked) {
      cancelAsked = true;
      const answer = await postRunCancel(requestId).catch(() => null);
      if (!answer?.run) throw uncertainStyleRun();
      if (!runIsMoving(answer.run)) return answer.run.state === "canceled" ? null : styleResult(answer.run, request);
    }
    const run = await getRunByRequestId(requestId).catch(() => null);
    if (run && !runIsMoving(run)) return run.state === "canceled" ? null : styleResult(run, request);
    await new Promise<void>((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
  }
  throw uncertainStyleRun();
}

function isLocalStyleQuote(plan: RunPlanView, request: GenerateRequest): boolean {
  const [image, ...rest] = plan.steps.filter((step) => step.disposition === "run");
  return Boolean(plan.planHash && image && rest.length === 0 && image.nodeId === FORM_NODES.image
    && image.lane.provider === request.provider && image.lane.model === request.model && image.lane.billing === "credits"
    && image.estimate.unit === "credits" && image.estimate.basis === "exact" && image.estimate.source.startsWith("fal-price:")
    && image.estimate.amount !== null && image.estimate.amount > 0);
}

/** Send the same frozen style inputs and quote hash after the user confirms. */
export async function runStyleWorkflow(request: GenerateRequest & { requestId: string }, signal: AbortSignal): Promise<GenerateItem | null> {
  const { prompt, provider, model, size, format, references, requestId } = request;
  const bindings = { prompt, provider, model, size, format, references, mpwEnabled: false, promptMode: "direct" };
  const submission: TemplateSubmission = { template: { ...BASIC_IMAGE_TEMPLATE, bindings }, requestId };
  signal.throwIfAborted();
  const plan = await planTemplateRun(submission);
  signal.throwIfAborted();
  // The server quotes cloud-backed Seedream as an upper bound and the local development route as exact.
  if (!isLocalStyleQuote(plan, request)) throw new Error(t("provider.falNotReady"));
  const dialog = planDialogModel(plan, { labelOf: () => t("runPlan.kind.image"), settings: settingsRowsOf(t, bindings), showPlanInfo: true });
  const outcome = await askPlanConfirm(dialog);
  if (!outcome || outcome.spendCap === null || signal.aborted) return null;
  // The plan hash does not include the estimate basis, so recheck it after the dialog.
  const latest = await planTemplateRun(submission);
  if (signal.aborted) return null;
  if (!isLocalStyleQuote(latest, request) || latest.planHash !== plan.planHash) throw new Error(t("provider.falNotReady"));
  try {
    await submitTemplateRun({ ...submission, expectedPlanHash: plan.planHash, spendCap: outcome.spendCap });
  } catch (error) {
    // A lost response or server error can arrive after the run was accepted.
    const status = error instanceof Error && "status" in error ? error.status : undefined;
    if (typeof status !== "number" || status >= 500) throw uncertainStyleRun();
    throw error;
  }
  return followStyleRun(requestId, request, signal);
}
