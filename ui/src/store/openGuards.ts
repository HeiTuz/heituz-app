import { bindingsKeyOf, type FormBindings } from "../lib/basicImageForm";
import { useFormRunStore } from "./formRunState";
import { useAppStore } from "./useAppStore";
import type { GraphNode } from "./storeTypes";

/**
 * Moving one wish between the create form and a workflow session. The server holds a wish per scope (a session, or the form's own
 * sessionless one), so a request that is running or in doubt on one side is not seen from the other. Until the server reads both
 * scopes as one, the app does not move a wish across while the other side has an attempt that may be billed or is still going:
 * the user decides that attempt first (check it again, or wait), then opens.
 */

/** The form's values without the reference bytes: a run held by the ledger names uploaded images by digest, so only their number can be compared. */
function wishKeyOf(bindings: FormBindings): string {
  const { references, ...rest } = bindings;
  return bindingsKeyOf({ ...rest, references: Array.isArray(references) ? references.length : 0 });
}

/** A form request with these values is running in this window, or its outcome is in doubt. */
export function formRunHoldsWish(bindings: FormBindings): boolean {
  const { active, templateHolds } = useFormRunStore.getState();
  if (active[bindingsKeyOf(bindings)]) return true;
  const wanted = wishKeyOf(bindings);
  return templateHolds.some((entry) => entry.context.bindings !== null && wishKeyOf(entry.context.bindings as FormBindings) === wanted);
}

/** The image node is working, or the ledger holds an attempt of it that may have been billed. */
export function nodeRunHoldsWish(image: GraphNode | undefined): boolean {
  if (!image) return false;
  const data = image.data;
  return Boolean(data.ledgerHold) || data.status === "pending" || data.status === "reconciling";
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/** Whether putting these values in the create form would discard a prompt or a reference the user has there. */
export function wouldDiscardFormInput(bindings: FormBindings): boolean {
  const state = useAppStore.getState();
  const refs = Array.isArray(bindings.references) ? bindings.references.filter((ref): ref is string => typeof ref === "string") : [];
  const promptLost = state.prompt.trim() !== "" && state.prompt !== bindings.prompt;
  const refsLost = state.referenceImages.length > 0 && !sameList(state.referenceImages, refs);
  return promptLost || refsLost;
}
