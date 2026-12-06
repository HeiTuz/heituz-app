import { offlineRunAccounts } from "../lib/api-runs";
import {
  planTemplateRun, submitTemplateRun, type TemplateRunPlanView, type TemplateSubmission,
} from "../lib/api-template-runs";
import { BASIC_IMAGE_TEMPLATE, FORM_NODES, type FormBindings, type FormKey } from "../lib/basicImageForm";
import { readCreditContext } from "../hooks/useCreditPlan";
import { planSpendsCredits } from "../lib/creditPlanModel";
import { IS_DEV_UI } from "../lib/devMode";
import { bindingRows } from "../lib/formFieldLabel";
import { isDontAsked, rememberDontAsk } from "../lib/planDontAsk";
import { planDialogModel, type PlanDialogModel, type PlanDialogOutcome } from "../lib/runPlanDialogModel";
import { t } from "../i18n";
import { markWorkDefaultsSeen, workDefaultsSeen } from "./workSettingsRequest";
import { useFormRunStore } from "./formRunState";

/**
 * The plan of a form run: asked for, shown, and only the plan the user confirmed is started (split from storeFormRun.ts, which
 * follows the run after this).
 */

/** What shows a plan to the user and brings back the answer (null: no). */
export type Ask = (model: PlanDialogModel) => Promise<PlanDialogOutcome | null>;

/**
 * A plan the server keeps refusing as changed is the user's to look at again, not something to ask for without end. A change between
 * the plan and the send (a settings edit, a hold settling, a price update) is rare, and the answer to it is one more plan; three
 * in a row means something keeps moving under the form, so the error is shown instead of a fourth dialog.
 */
const MAX_REPLANS = 3;
const PLAN_ROW_KEYS: readonly FormKey[] = ["prompt", "mpwEnabled", "mpwEngine", "mpwModel", "provider", "model", "size", "quality", "format", "moderation",
  "imageToolModel", "reasoningEffort", "webSearchEnabled", "promptMode", "references"];

const labelOfStep = (nodeId: string): string => t(nodeId === FORM_NODES.mpw ? "runPlan.kind.mpw" : "runPlan.kind.image");
const errorCodeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** The image step is held when a request in doubt asked for the same values: the same workflow content is the same wish. */
function heldNodesOf(plan: TemplateRunPlanView): readonly string[] {
  const hash = plan.provenance?.workflowHash;
  if (!hash) return [];
  const key = `template:${hash}`;
  return useFormRunStore.getState().templateHolds.some((entry) => entry.hold.intentKey === key) ? [FORM_NODES.image] : [];
}

/**
 * The user's answer to the plan. A plan they asked not to be asked about again while the app is open goes ahead without the
 * dialog, unless it replaces a plan the server refused as changed: then they see it. Before the work defaults are seen "don't ask
 * again" is not honoured, and confirming the plan is what marks them seen (a cancel, "change settings" or a blocked plan leaves
 * them unseen). The caller's own `skipDialog` (the "generate anew" path, which the person already confirmed and which a first create
 * never reaches) is left as it is: the credit invariant tests pin it.
 */
async function confirmPlan(plan: TemplateRunPlanView, bindings: FormBindings, ask: Ask, changed: boolean, anew = false): Promise<PlanDialogOutcome | null> {
  // The credit plan is asked only when this plan spends credits; a plan on the user's own account never waits for it.
  const credit = planSpendsCredits(plan) ? await readCreditContext() : {};
  const model = planDialogModel(plan, {
    ...credit, labelOf: labelOfStep, settings: bindingRows(t, bindings, PLAN_ROW_KEYS), template: plan.provenance?.template ?? BASIC_IMAGE_TEMPLATE, showPlanInfo: Boolean(IS_DEV_UI),
    // The explicit "generate anew" names the attempt in doubt, so that request does not hold its own replacement.
    heldNodeIds: anew ? [] : heldNodesOf(plan), changed,
  });
  if (!changed && workDefaultsSeen() && isDontAsked(model.dontAskKey)) return { spendCap: null, dontAsk: true };
  const outcome = await ask(model);
  if (outcome?.dontAsk && model.dontAskKey) rememberDontAsk(model.dontAskKey);
  if (outcome) markWorkDefaultsSeen();
  return outcome;
}

/**
 * Plan, show, and start the plan the user confirmed. `skipDialog` names the first plans the caller has already settled (they spend
 * no credits: a plan that does is never skipped, whatever the rule says): those are sent without the dialog and without a ceiling, but still
 * with their hash, so a plan that grew a credits step in the meantime is refused and shown. When the server says the plan is no longer the one shown (409 PLAN_CHANGED), the
 * plan is asked for again and shown again with a notice, never started on the old answer. An account the plan sends through that
 * is signed out (accounts ready:false, or 422 ACCOUNT_OFFLINE at the send) shows the plan blocked, never skipped. False: the user
 * said no or could not go ahead, nothing was sent.
 */
export async function startConfirmedPlan(
  submission: TemplateSubmission, bindings: FormBindings, ask: Ask, skipDialog?: (plan: TemplateRunPlanView) => boolean,
  stillValid?: () => Promise<boolean>,
): Promise<boolean> {
  for (let replans = 0; ; replans += 1) {
    const plan = await planTemplateRun(submission);
    useFormRunStore.setState({ lastPlanHash: plan.planHash.slice(0, 12) });
    // A signed-out account is the user's to see: the plan is shown blocked even when the caller settled it already.
    const offline = (plan.accounts ?? []).some((account) => account.ready === false);
    // I1: a plan that spends credits is never skipped, whatever the caller's rule says: it is always shown and sent with the ceiling confirmed.
    const skipped = replans === 0 && !offline && !planSpendsCredits(plan) && skipDialog?.(plan) === true;
    const outcome = skipped ? { spendCap: null } : await confirmPlan(plan, bindings, ask, replans > 0, Boolean(submission.supersedesAttemptId));
    // The dialog can stay open for a long time: whatever the question assumed is checked again right before the send.
    if (!outcome || (!skipped && stillValid && !await stillValid())) return false;
    try {
      await submitTemplateRun({ ...submission, expectedPlanHash: plan.planHash, ...(outcome.spendCap === null ? {} : { spendCap: outcome.spendCap }) });
      return true;
    } catch (error) {
      // The account signed out between the plan and the send: the same plan is shown again, blocked, and nothing was started.
      const accounts = offlineRunAccounts(error);
      if (accounts.length > 0) {
        await confirmPlan({ ...plan, accounts }, bindings, ask, false, Boolean(submission.supersedesAttemptId));
        return false;
      }
      if (errorCodeOf(error) !== "PLAN_CHANGED" || replans >= MAX_REPLANS) throw error;
    }
  }
}
