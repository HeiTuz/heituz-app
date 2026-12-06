import { useSyncExternalStore } from "react";
import type { CreditPlanAnswer } from "../../../shared/cloud/plans";
import { readCreditPlan } from "../lib/creditPlan";
import { jsonFetch } from "../lib/api-core";
import { BETA_CONSENT_VERSION } from "../../../shared/cloud/consentVersion";
import { CREDIT_DEV_UI, creditContextOf, creditRunStateOf, noteCreditRunState, type CreditContext, type CreditRunState } from "../lib/creditPlanModel";
import { runIsMoving } from "../lib/nodeRunPlan";
import { loadRunCap } from "../lib/runCreditCap";
import { createSharedPoller } from "../lib/sharedPoller";
import { useFormRunStore } from "../store/formRunState";

/** Fired when something outside the poll changed the plan (a payment page came back, a setting changed), so screens read it again. */
export const CREDIT_PLAN_CHANGED_EVENT = "imggen2:credit-plan-changed";

const READY_RECHECK_MS = 60_000;
const NOT_READY_RECHECK_MS = 5 * 60_000;
const RETRY_BASE_MS = 30_000;

const READ_FAILED: CreditPlanAnswer = { state: "error", code: "CREDIT_PLAN_READ_FAILED" };

function recheckAfter(answer: CreditPlanAnswer): number {
  noteCreditRunState(creditRunStateOf(answer));
  if (answer.state === "error") return RETRY_BASE_MS;
  return answer.state === "ready" || answer.state === "ready-beta" ? READY_RECHECK_MS : NOT_READY_RECHECK_MS;
}

/**
 * One read of the credit plan shared by everything that shows it. Coming back to the window ("focus") reads the plan again; a build
 * without a cloud answers `unavailable` and is asked only now and then. A failed read becomes an `error` answer, so null only ever
 * means that the first read has not answered yet.
 */
const creditPlan = createSharedPoller<CreditPlanAnswer>({
  read: readCreditPlan,
  after: recheckAfter,
  retryBase: RETRY_BASE_MS,
  onError: () => { noteCreditRunState("failed"); return READ_FAILED; },
  refreshOn: ["focus", CREDIT_PLAN_CHANGED_EVENT],
});

/**
 * A run that has just finished may have spent credits, so the balance is read again at once instead of at the next poll (plan v2 C6: the line
 * after a run states the balance of that read). Two signals count as a finish: the create form's run leaving its moving states, and the app's list
 * of requests in flight getting shorter (a canvas run, a classic request). The app store is reached through a dynamic import, so this file keeps
 * no static import cycle with the store that imports it.
 */
export function watchCreditCompletions(): () => void {
  let moving = (() => { const run = useFormRunStore.getState().run; return run !== null && runIsMoving(run); })();
  const offForm = useFormRunStore.subscribe((state) => {
    const now = state.run !== null && runIsMoving(state.run);
    if (moving && !now) void creditPlan.refresh();
    moving = now;
  });
  let offApp: (() => void) | null = null;
  let stopped = false;
  void import("../store/useAppStore").then(({ useAppStore }) => {
    if (stopped) return;
    let inFlight = useAppStore.getState().inFlight.length;
    offApp = useAppStore.subscribe((state) => {
      if (state.inFlight.length < inFlight) void creditPlan.refresh();
      inFlight = state.inFlight.length;
    });
  }).catch(() => undefined);
  return () => { stopped = true; offForm(); offApp?.(); };
}

let watchers = 0;
let unwatch: (() => void) | null = null;
const subscribeToCreditPlan = (listener: () => void): (() => void) => {
  const off = creditPlan.subscribe(listener);
  if (watchers++ === 0) unwatch = watchCreditCompletions();
  return () => { off(); if (--watchers === 0) { unwatch?.(); unwatch = null; } };
};

export function useCreditPlan(): CreditPlanAnswer | null {
  return useSyncExternalStore(subscribeToCreditPlan, creditPlan.getSnapshot, creditPlan.getSnapshot).data;
}

export const refreshCreditPlan = (): Promise<void> => creditPlan.refresh();

/** The entries that do not go through the generate button ask here, with a fresh read. */
export async function readCreditRunState(): Promise<CreditRunState> {
  await creditPlan.refresh();
  return creditRunStateOf(creditPlan.getSnapshot().data);
}

/** Waits for the sign-in in the system browser, however long it takes; the signal gives up on it. Rejects when it failed. */
export async function cloudLogin(signal: AbortSignal): Promise<void> {
  try {
    await jsonFetch("/api/cloud/login", { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consentVersion: BETA_CONSENT_VERSION }) });
  } finally {
    await creditPlan.refresh();
  }
}

/** Sends the consent to the current beta terms with the saved session's token; no sign-out. Rejects when the cloud or the app server refused it. */
export async function cloudConsent(): Promise<void> {
  try {
    await jsonFetch("/api/cloud/consent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consentVersion: BETA_CONSENT_VERSION }) });
  } finally {
    await creditPlan.refresh();
  }
}

export type CloudLogoutOutcome = "signedOut" | "remoteRevokeFailed";
type CloudLogoutAnswer = {
  readonly state: "signedOut";
  readonly warning?: "CLOUD_REMOTE_REVOKE_FAILED";
};

export async function cloudLogout(onResult?: (outcome: CloudLogoutOutcome) => void): Promise<CloudLogoutOutcome> {
  try {
    const answer = await jsonFetch<CloudLogoutAnswer>("/api/cloud/logout", { method: "POST" });
    const outcome = answer.warning === "CLOUD_REMOTE_REVOKE_FAILED" ? "remoteRevokeFailed" : "signedOut";
    onResult?.(outcome);
    return outcome;
  } finally {
    await creditPlan.refresh();
  }
}

/** For code outside React (the plan dialogs): read now, then say what the dialog should know. */
export async function readCreditContext(): Promise<CreditContext> {
  await creditPlan.refresh();
  return creditContextOf(creditPlan.getSnapshot().data, loadRunCap(), CREDIT_DEV_UI);
}
