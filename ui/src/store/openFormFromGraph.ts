import { useAppStore } from "./useAppStore";
import { applyFormBindings } from "./applyFormBindings";
import { nodeRunHoldsWish, wouldDiscardFormInput } from "./openGuards";
import { bindingsOfCanvas } from "../lib/basicImageCanvas";
import { formFieldLabel } from "../lib/formFieldLabel";
import { navigateTo } from "../lib/navigate";
import { t } from "../i18n";

/**
 * "Open as form": a canvas that is still the shape of `basic-image` is read back into the create form. The graph is not touched
 * and nothing is submitted. Until the settings-restore dialog exists there is nothing to ask the user
 * before the form's values are replaced, so the form is only taken over when that loses nothing: it is empty, or already holds
 * the graph's prompt and references. Otherwise the user is told to clear it first. The toast names what could not be applied.
 */

export function openFormFromGraph(): boolean {
  const state = useAppStore.getState();
  const bindings = bindingsOfCanvas({ nodes: state.graphNodes, edges: state.graphEdges });
  if (!bindings) { state.showToast(t("formBanner.changed"), true); return false; }
  // The form's attempts are held apart from the session's (the ledger scopes a wish per session), so an attempt of the node that is
  // running or may have been billed must be settled before the same values are run from the form.
  if (nodeRunHoldsWish(state.graphNodes.find((node) => node.type === "imageNode"))) { state.showToast(t("formBanner.nodeHeld"), true); return false; }
  if (wouldDiscardFormInput(bindings)) { state.showToast(t("formBanner.formHasInput"), true); return false; }
  const skipped = applyFormBindings(bindings);
  navigateTo("classic");
  const names = skipped.map((key) => formFieldLabel(t, key)).join(", ");
  useAppStore.getState().showToast(skipped.length ? t("formBanner.openedPartly", { names }) : t("formBanner.opened"), skipped.length > 0);
  return true;
}
