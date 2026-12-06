import type { CreditPlanAnswer, PlanIntent } from "../../../shared/cloud/plans";
import { jsonFetch } from "./api-core";
import { desktopBridge } from "./desktopShell";
import { openPlanPageWith, type PlanPageResult } from "./planPageOpen";

/** The state the credit plan screens branch on (GET /api/credit-plan). A build without HeiTuz sign-in answers `unavailable`. */
export function readCreditPlan(): Promise<CreditPlanAnswer> {
  return jsonFetch<CreditPlanAnswer>("/api/credit-plan");
}

export interface PlanPageRequest {
  readonly intent: PlanIntent;
  readonly planId?: string | undefined;
  readonly addonId?: string | undefined;
}

/**
 * Opens the web payment page in the system browser. The app never takes a payment: it asks the server for the page's address
 * and opens that, and the page does the rest with the user's own sign-in. Sign-up, changing the plan, adding credits and canceling all go
 * this way (decisions 14 and 20).
 *
 * In the desktop app the main process opens the system browser and answers whether it worked, so `opened`/`failed` are certain.
 * Elsewhere the window is opened without `noopener` (which hides whether a window came back) and cut loose right after (`opener = null`), so a blocked
 * pop-up shows as null, which is only `unconfirmed`: the caller offers the address instead of claiming a failure.
 */
export function openPlanPage(request: PlanPageRequest): Promise<PlanPageResult> {
  return openPlanPageWith({
    requestLink: (body) => jsonFetch<{ url: string }>("/api/credit-plan/link", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    openExternalPage: desktopBridge()?.openExternalPage,
    openWindow: (url) => {
      const opened = window.open(url, "_blank");
      if (opened) { try { opened.opener = null; } catch { /* a window we cannot reach is still open */ } }
      return opened;
    },
  }, request);
}

const two = (n: number): string => String(n).padStart(2, "0");

/** A local calendar day as YYYY-MM-DD. Billing lines name a day the person lives in, not the UTC one (the plan block and the plan dialog say the same date). */
export function localDateOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** A local wall-clock moment as YYYY-MM-DD HH:mm: credits lapse at an exact time. */
export function localMomentOf(at: number): string {
  const d = new Date(at);
  return `${localDateOf(at)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
