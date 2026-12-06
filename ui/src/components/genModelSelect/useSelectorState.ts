import { useGrokStatus } from "../../hooks/useGrokStatus";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { useI18n } from "../../i18n";
import { deriveComfyDisplay } from "../../lib/comfyDisplay";
import { IS_DEV_UI } from "../../lib/devMode";
import { REASONING_EFFORT_OPTIONS } from "../../lib/reasoning";
import { laneConnectionOf, subscriptionConnectionOf } from "../../lib/subscriptionConnection";
import { selectionHandlersOf } from "./selectionHandlers";
import { selectorRowsOf } from "./selectorRows";
import { useGenSelection } from "./useGenSelection";
import { useAccountStatus } from "../../hooks/useAccountStatus";
import { catalogHintOf, creditRowsOf } from "../../lib/creditRow";

export interface SelectorOptions {
  readonly effortInMenu: boolean;
  /** The selected rows' chips are drawn beside the selects (and so left out of the closed controls). */
  readonly chipStrip: boolean;
}

/** Everything the generation selector shows and does, from the store, the lane catalog and the account statuses. */
export function useSelectorState({ effortInMenu, chipStrip }: SelectorOptions) {
  const { t } = useI18n();
  const selection = useGenSelection();
  const { provider } = selection;
  const laneSnapshot = useLaneCatalog();
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  // The credit state of the shared read (`AccountStatus.credits.state`, which tells ready from ready-in-beta); the rows of both lists read it, and the list
  // follows it when the read changes. Not the state of the last run (`creditRunStateNow`), which cannot.
  const creditState = useAccountStatus().status.credits.state;

  const rows = selectorRowsOf({
    t, devUi: IS_DEV_UI, selection, laneSnapshot, effortInMenu,
    chipsBesideSelects: chipStrip, connectionOf: (lane) => laneConnectionOf(lane, oauth, grok),
    credit: creditRowsOf(creditState, t, IS_DEV_UI, catalogHintOf(laneSnapshot.catalog)),
  });
  const handlers = selectionHandlersOf({ selection: { ...selection.actions, provider }, creditState });
  const comfyDisplay = provider === "comfy"
    ? deriveComfyDisplay(laneSnapshot, { comfyWorkflow: selection.comfyWorkflow, comfyVideoWorkflow: selection.comfyVideoWorkflow })
    : null;
  return {
    t, provider, laneSnapshot, rows, handlers, comfyDisplay,
    /** The home screen's answer: no account at all is connected. */
    noAccountConnected: subscriptionConnectionOf(oauth, grok).state === "disconnected",
    currentEffort: REASONING_EFFORT_OPTIONS.find((option) => option.value === selection.reasoningEffort),
  };
}
