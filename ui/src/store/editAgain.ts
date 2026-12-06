import type { FormBindings } from "../lib/basicImageForm";
import type { GenerateItem } from "../types";
import { submitFormRunImpl } from "./storeFormRun";
import { useAppStore } from "./useAppStore";

/**
 * Runs the edited setup of a result as a new template run: the same path as the create form (plan, the user's confirmation,
 * start, follow), so nothing here sends anything by itself. The new result remembers the one it came from.
 */
export function submitEditAgain(item: GenerateItem, bindings: FormBindings): Promise<void> {
  return submitFormRunImpl(bindings, useAppStore.setState, useAppStore.getState, undefined, item.filename ?? null);
}
