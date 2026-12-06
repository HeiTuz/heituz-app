import { t } from "../i18n";
import type { FormBindings } from "../lib/basicImageForm";
import { mpwBlockReason, mpwBlockReasonOfRun, type MpwBlockReason } from "../lib/mpwGate";
import { useMpwStore } from "./mpwStore";
import type { StoreGet } from "./storeTypes";
import { mpwDefaultOn } from "../../../lib/mpw/target";

/** The model whose own prompt rewriting keeps a switched-on MPW out of a form run or an opened workflow, or null when MPW is not held off. */
export function mpwHeldOffModel(model: unknown): string | null {
  const id = String(model ?? "");
  return useMpwStore.getState().enabled && !mpwDefaultOn(id) ? id : null;
}

/** Says why the run did not start: no account (connect one) or a connected account that does not serve the saved model (connecting again would not help). */
function toastBlock(get: StoreGet, reason: MpwBlockReason): true {
  get().showToast(t(reason === "model" ? "mpw.modelUnavailable" : "mpw.needsConnect"), true);
  return true;
}

/**
 * Whether MPW stands in the way of a generation: it is switched on and the chosen account is not usable. The generation then does
 * not start - no plan is asked for, nothing is sent - and the toast says why. The form shows the same reason with its two ways
 * out beside the button. The accounts are read first when the app has not asked yet, so a fresh start is not judged on the
 * starting value.
 */
export async function mpwStopsEntry(get: StoreGet): Promise<boolean> {
  const mpw = useMpwStore.getState();
  if (!mpw.enabled) return false;
  if (!mpw.statusKnown) await mpw.refresh();
  const refreshed = useMpwStore.getState();
  if (refreshed.statusFailed || !refreshed.statusKnown) {
    get().showToast(refreshed.error ?? t("mpw.errors.generic"), true);
    return true;
  }
  const reason = mpwBlockReason(refreshed);
  return reason === null ? false : toastBlock(get, reason);
}

/**
 * The same stop for a run whose values are already fixed (the form's run, "edit and run again", "generate anew", the form held
 * against a request in doubt): the judgement is `mpwBlockReasonOfRun` on the MPW setting in the bindings. Every way of sending a
 * template run passes here before any plan request or send: submitFormRunImpl, sendAnew (and the question before it), and the
 * re-attach flow's judging of the form. A classic "generate anew" does not: it re-sends the prepared prompt it recorded and
 * runs no MPW step.
 */
export async function mpwStopsBindings(bindings: FormBindings, get: StoreGet): Promise<boolean> {
  if (bindings.mpwEnabled !== true) return false;
  const mpw = useMpwStore.getState();
  if (!mpw.statusKnown) await mpw.refresh();
  const refreshed = useMpwStore.getState();
  if (refreshed.statusFailed || !refreshed.statusKnown) {
    get().showToast(refreshed.error ?? t("mpw.errors.generic"), true);
    return true;
  }
  const reason = mpwBlockReasonOfRun(bindings, refreshed);
  return reason === null ? false : toastBlock(get, reason);
}
