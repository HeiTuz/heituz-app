import type { ModelCapability } from "../../../../shared/capability/schema";
import { useGrokStatus } from "../../hooks/useGrokStatus";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { isCreditLane } from "../../lib/modelRowChips";
import { laneConnectionOf, type LaneConnection } from "../../lib/subscriptionConnection";
import { useAppStore } from "../../store/useAppStore";
import type { Provider } from "../../types";
import { usesStyleWorkflow } from "./styleWorkflow";

/**
 * What stands between the styles screen and a run, said before the button is pressed (plan v2 M13):
 *  - `connect`: the selected lane bills the user's own account and that account is not connected, so the screen offers "connect an account" in
 *    the button's place;
 *  - `creditModel`: the selected credit model has no style workflow that can confirm a spend;
 *  - `clear`: nothing in the way, or nothing known yet (a lane whose account has not answered claims nothing, so no notice flashes by).
 */
export type StylesGuard = "clear" | "connect" | "creditModel";

export interface StylesGuardInput {
  readonly provider: string;
  readonly capabilities: readonly ModelCapability[] | null | undefined;
  /** The selected lane's own connection answer (`laneConnectionOf`). */
  readonly connection: LaneConnection;
  readonly hasWorkflow?: boolean;
}

export function stylesGuardOf({ provider, capabilities, connection, hasWorkflow }: StylesGuardInput): StylesGuard {
  if (isCreditLane(provider, capabilities) && !hasWorkflow) return "creditModel";
  return connection === "disconnected" ? "connect" : "clear";
}

/**
 * The lane "switch to my account" picks: ChatGPT unless only Grok is connected. Switching changes the selection and runs nothing; the model
 * is the one the lane remembers, which is its default until the user picks another.
 */
export function ownAccountLaneOf(chatgpt: LaneConnection, grok: LaneConnection): Provider {
  return chatgpt !== "connected" && grok === "connected" ? "grok" : "oauth";
}

export interface StylesGuardState {
  readonly guard: StylesGuard;
  /** True when the selected model is billed by credits; the payer chip says so. */
  readonly paidByCredits: boolean;
  /** Switches the selection to the user's own account's model. Starts nothing. */
  readonly switchToOwnAccount: () => void;
}

/** The guard for the lane and model the screen runs with, read from the store and the shared account answers. */
export function useStylesGuard(): StylesGuardState {
  const provider = useAppStore((state) => state.provider);
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const hasWorkflow = useAppStore(usesStyleWorkflow);
  const setProvider = useAppStore((state) => state.setProvider);
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  const connection = laneConnectionOf(provider, oauth, grok);
  const paidByCredits = isCreditLane(provider, capabilities);
  return {
    guard: stylesGuardOf({ provider, capabilities, connection, hasWorkflow }),
    paidByCredits,
    switchToOwnAccount: () => setProvider(ownAccountLaneOf(laneConnectionOf("oauth", oauth, grok), laneConnectionOf("grok", oauth, grok))),
  };
}
