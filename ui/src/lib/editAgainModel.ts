import type { FormBindings, FormKey } from "./basicImageForm";
import type { RestoreSource } from "./restoreSource";

/**
 * "Run again": the prompt and the settings of a result, run as a new template run. This is the part that needs no screen: whether the
 * result carries enough to run again at all, and the values to run.
 */

/** Whether a result can be run again from here: its run is known and is the form's template. Anything less is a restore. */
export type EditAgainReadiness =
  | { readonly kind: "ready"; readonly bindings: FormBindings; readonly unresolvedUploads: number }
  | { readonly kind: "partial" };

export function editAgainReadiness(source: RestoreSource | null): EditAgainReadiness {
  if (source?.kind === "run" && source.template?.startsWith("basic-image@")) {
    return { kind: "ready", bindings: source.bindings, unresolvedUploads: source.unresolved.length };
  }
  return { kind: "partial" };
}

/** The values to run: the result's own, with the prompt and the edited settings replaced. Turning MPW off leaves its engine and model out, as the form does. */
export function editedBindings(original: FormBindings, prompt: string, overrides: Partial<Record<FormKey, unknown>>): FormBindings {
  const { mpwEngine, mpwModel, ...rest } = { ...original, ...overrides, prompt };
  return rest.mpwEnabled === false ? rest : { ...rest, ...(mpwEngine !== undefined ? { mpwEngine } : {}), ...(mpwModel !== undefined ? { mpwModel } : {}) };
}
