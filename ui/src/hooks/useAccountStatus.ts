import { useMemo } from "react";
import { useI18n } from "../i18n";
import { accountStatusOf, creditRowOf, paidEntryLock, type AccountStatus, type LaneEntry } from "../lib/accountStatus";
import { creditRowText } from "../lib/creditRow";
import { creditSurfaceStateOf, type CreditSurfaceState } from "../lib/creditPlanModel";
import { useFirstRunStore } from "../store/firstRunStore";
import { useCreditPlan } from "./useCreditPlan";
import { useGrokStatus } from "./useGrokStatus";
import { useKeyStatus } from "./useKeyStatus";
import { useOAuthStatus } from "./useOAuthStatus";

export interface AccountStatusApi {
  readonly status: AccountStatus;
}

/**
 * The account and credit state for any screen. It reads the shared polls
 * (`useOAuthStatus`, `useGrokStatus`, `useKeyStatus`, `useCreditPlan`: nothing new is requested) and the first-run store, and turns
 * them into one `AccountStatus` (lib/accountStatus.ts). The model lists, the cost line and the node locks read the same decisions
 * (`creditRowOf`, `costLineStateOf`, `paidEntryLock`) through their own pieces (`usePaidEntryLock` below, `lib/creditRow.ts`, `lib/costLine.ts`).
 */
export function useAccountStatus(): AccountStatusApi {
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  const { data: keyStatus, error: keyError } = useKeyStatus();
  const keyStatusFailed = keyStatus == null && keyError != null;
  const credit = useCreditPlan();
  const firstRun = useFirstRunStore((s) => s.firstRun);
  const status = useMemo(() => accountStatusOf({ oauth, grok, keyStatus, keyStatusFailed, credit, firstRun }), [oauth, grok, keyStatus, keyStatusFailed, credit, firstRun]);
  return { status };
}

/** What the paid entries (the node palette, the video nodes) read: whether they are locked, why, and the words for it. */
export interface PaidEntryLockApi {
  readonly locked: boolean;
  /** The credit state that locks the entry; null while it is open. */
  readonly reason: CreditSurfaceState | null;
  /** The credit row's words for that state ("checking", "HeiTuz sign-in needed", "beta registration needed"...); never "coming soon", which is a state that does not lock. */
  readonly reasonText: string | null;
}

const PAID_ENTRY_LANE: LaneEntry = { id: "paid-entry", billing: "credits", purpose: "video", status: "ready" };

/**
 * The one lock every paid entry without a plan dialog of its own reads (`paidEntryLock`): the same truth table as `paidFeatureLocked`, so
 * only the words change with the state. A product build also locks while the credit read is loading, signed out or failed; the beta lock
 * holds in every build. The model rows of the form are not behind it (`creditRowSelectable`): their run is answered by the plan dialog.
 */
export function usePaidEntryLock(devUi: boolean): PaidEntryLockApi {
  const { t } = useI18n();
  const state = creditSurfaceStateOf(useCreditPlan());
  const { locked, reason } = paidEntryLock({ credits: { state } }, devUi);
  return { locked, reason, reasonText: reason ? creditRowText(t, creditRowOf({ credits: { state, balance: null } }, PAID_ENTRY_LANE, null, devUi)) : null };
}
