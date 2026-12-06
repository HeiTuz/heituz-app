import type { BillingKind } from "../../../shared/capability/schema";
import { capabilityForSelection } from "../lib/modelCapabilitySelectors";
import { useAppStore } from "./useAppStore";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Who pays for the model a request's values name, as the capability list says; null while the list is not loaded or the model is unknown. */
export function billingOfValues(values: Readonly<Record<string, unknown>>): BillingKind | null {
  const state = useAppStore.getState();
  if (!state.modelCapabilities) return null;
  const selection = { provider: text(values.provider), model: text(values.model), imageToolModel: text(values.imageToolModel) };
  return capabilityForSelection(state.modelCapabilities, selection, state.provider)?.billing ?? null;
}
