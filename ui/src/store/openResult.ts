import { navigateTo } from "../lib/navigate";
import { t } from "../i18n";
import { useAppStore } from "./useAppStore";

/** Shows a result the history holds in the viewer of the create screen: "from this result" badges and "← original" links go here. */
export function openResultByFilename(filename: string): boolean {
  const state = useAppStore.getState();
  const target = state.history.find((entry) => entry.filename === filename);
  if (!target) {
    state.showToast(t("chain.originalGone"), true);
    return false;
  }
  state.selectHistory(target);
  navigateTo("classic");
  return true;
}
