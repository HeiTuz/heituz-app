import { create } from "zustand";
import { PROVIDER_SURFACE_SUPPORT, isCoreProviderId } from "../generated/providers";
import { t } from "../i18n";
import { formBindingsOf, type FormKey } from "../lib/basicImageForm";
import { imageOptionSupport } from "../lib/imageOptionSupport";
import { capabilityForSelection } from "../lib/modelCapabilitySelectors";
import { navigateTo } from "../lib/navigate";
import { getResultBySha } from "../lib/api-results";
import { buildRestoreModel, keysOfParts, resultRefsOf, type RestoreModel, type RestoreRowId } from "../lib/restoreModel";
import { resolveRestoreSource, type RestoreSource } from "../lib/restoreSource";
import { addResultReference, restoreResultReferences } from "../lib/resultReference";
import type { GenerateItem, Provider } from "../types";
import { defaultReasoningEffortFor } from "../lib/reasoning";
import { applyFormBindings, formValueIsApplicable } from "./applyFormBindings";
import { requestPromptFocus } from "./promptFocus";
import { formSourceOf } from "./storeFormRun";
import { useAppStore } from "./useAppStore";

/**
 * "Restore settings" from a result: the table is built from where the result came from (`resolveRestoreSource`), the user ticks
 * the parts to put back, and only the form's own values change. Nothing is submitted, no prompt is refined and no credit is
 * reserved: the cost is shown by the plan dialog when the user presses generate.
 */

export interface PendingRestore {
  readonly item: GenerateItem;
  readonly source: RestoreSource;
  readonly model: RestoreModel;
}

export const useRestoreStore = create<{ pending: PendingRestore | null }>(() => ({ pending: null }));

const laneSelectable = (provider: string): boolean => isCoreProviderId(provider) && PROVIDER_SURFACE_SUPPORT[provider].generate.supported;

/** The panel as the restore compares it: an unpicked effort sends nothing, but the panel runs with (and shows) its lane default. */
function currentBindings(state: ReturnType<typeof useAppStore.getState>) {
  const current = formBindingsOf(formSourceOf(state));
  const takesEffort = imageOptionSupport(state.provider, state.imageModel).has("reasoningEffort");
  return current.reasoningEffort === undefined && takesEffort ? { ...current, reasoningEffort: state.reasoningEffort } : current;
}

function modelOf(source: RestoreSource, goneResults: ReadonlySet<string>): RestoreModel {
  const state = useAppStore.getState();
  return buildRestoreModel(t, {
    source, goneResults, current: currentBindings(state), isApplicable: formValueIsApplicable, laneSelectable,
    billingOf: (provider, model, imageToolModel) => (state.modelCapabilities
      ? capabilityForSelection(state.modelCapabilities, { provider, model, imageToolModel }, state.provider)?.billing ?? null : null),
  });
}

/** The result references the library no longer holds. A lookup that fails says nothing, so such a result is not called gone. */
async function goneResultsOf(source: RestoreSource): Promise<ReadonlySet<string>> {
  const hashes = resultRefsOf(source.bindings as Record<string, unknown>);
  const found = await Promise.all(hashes.map((hash) => getResultBySha(hash).then((entry) => (entry ? null : hash), () => null)));
  return new Set(found.filter((hash): hash is string => hash !== null));
}

/**
 * A result made with no effort picked records none, but it ran on its lane's default; the table shows and restores that default
 * (which clears a pick, applyRequestReasoningEffort), so a pick left in the panel does not silently replace what the result used.
 */
export function withLaneEffort(source: RestoreSource): RestoreSource {
  const { bindings } = source;
  if (bindings.reasoningEffort !== undefined || typeof bindings.provider !== "string") return source;
  const model = typeof bindings.model === "string" ? bindings.model : "";
  if (!imageOptionSupport(bindings.provider as Provider, model).has("reasoningEffort")) return source;
  return { ...source, bindings: { ...bindings, reasoningEffort: defaultReasoningEffortFor(bindings.provider) } };
}

/** Opens the table for a result, or says the result records no setup to restore. */
export async function openSettingsRestore(item: GenerateItem): Promise<boolean> {
  const resolved = await resolveRestoreSource(item);
  const source = resolved ? withLaneEffort(resolved) : null;
  if (!source) {
    useAppStore.getState().showToast(t("restore.nothing"), true);
    return false;
  }
  useRestoreStore.setState({ pending: { item, source, model: modelOf(source, await goneResultsOf(source)) } });
  return true;
}

export function closeSettingsRestore(): void {
  useRestoreStore.setState({ pending: null });
}

/** Puts the ticked parts in the form and opens it. The prompt gets the focus; nothing is sent. */
export async function applySettingsRestore(parts: ReadonlySet<RestoreRowId>): Promise<void> {
  const pending = useRestoreStore.getState().pending;
  if (!pending) return;
  const withoutReferences = new Set([...parts].filter((part) => part !== "references"));
  const keys: Set<FormKey> = keysOfParts(withoutReferences);
  const failedKeys = applyFormBindings(pending.source.bindings, keys);
  let applied = withoutReferences.size - failedKeys.length;
  let gone = 0;
  let changed = false;
  if (parts.has("references")) {
    const outcome = await restoreResultReferences(pending.model.resultReferences);
    applied += outcome.added > 0 ? 1 : 0;
    gone = outcome.gone;
    changed = outcome.changed;
  }
  closeSettingsRestore();
  navigateTo("classic");
  requestPromptFocus();
  const show = useAppStore.getState().showToast;
  show(t("restore.done", { n: applied, m: pending.model.skipped.length + failedKeys.length + gone + (changed ? pending.model.resultReferences.length : 0) }));
  if (changed) show(t("chain.refFailed"), true);
}

/** Only the result itself, as a reference: the form's other values stay as they are. */
export async function addRestoredResultAsReference(): Promise<void> {
  const pending = useRestoreStore.getState().pending;
  if (!pending) return;
  closeSettingsRestore();
  await addResultReference(pending.item);
}
