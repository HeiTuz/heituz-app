import { comfyDisplayMessageKey } from "../lib/comfyDisplay";
import { ModelBillingChips } from "./ModelBillingChip";
import { ConnectAccountAction } from "./genModelSelect/ConnectAccountAction";
import { GenSelects } from "./genModelSelect/GenSelects";
import { ModelSelectNotice } from "./genModelSelect/ModelSelectNotice";
import { selectedChipsOf } from "./genModelSelect/selectorRows";
import { useSelectorState } from "./genModelSelect/useSelectorState";

type GenProviderModelSelectProps = {
  compact?: boolean;
  effortInMenu?: boolean;
  /** Draw the selected row's billing chips under the selects. The create form shows its own facts chips and turns this off. */
  showChips?: boolean;
  /**
   * The create form has its own connect hint (FormConnectHint) under this select, which speaks while no account at all is
   * connected. Set this there so the section never carries two "Connect account" buttons; with one account connected and the
   * selected lane's not, the hint is silent and this select's button stays.
   */
  formConnectHint?: boolean;
};

/**
 * The lane select and the model select. Each row says who pays (account, credits, connect needed, coming soon, not verified);
 * the rows and the chips are built in lib/laneRows.ts and lib/modelRows.ts, the state in genModelSelect/useSelectorState.ts.
 * A selected row that needs a connection gets a button to the account block; picking the row does not open it.
 */
export function GenProviderModelSelect({ compact = false, effortInMenu = true, showChips = true, formConnectHint = false }: GenProviderModelSelectProps = {}) {
  // Compact surfaces (the phone bar) have no room for a strip: their closed controls keep the chip words instead.
  const chipStrip = showChips && !compact;
  const state = useSelectorState({ effortInMenu, chipStrip });
  const { t, laneSnapshot, comfyDisplay, noAccountConnected } = state;
  const selectedChips = selectedChipsOf(state.rows);
  const connectAction = selectedChips.includes("needsConnect") && !(formConnectHint && noAccountConnected);
  return (
    <div className={`image-model-select image-model-select--sidebar gen-provider-model${compact ? " is-compact" : ""}`}>
      <GenSelects state={state} />
      {chipStrip ? <ModelBillingChips chips={selectedChips} /> : null}
      {connectAction ? <ConnectAccountAction /> : null}
      <ModelSelectNotice
        comfy={comfyDisplay ? {
          message: t(comfyDisplayMessageKey(comfyDisplay, laneSnapshot)),
          ...(laneSnapshot.phase === "error" ? { onRefresh: () => void laneSnapshot.refresh() } : {}),
        } : null}
      />
    </div>
  );
}
