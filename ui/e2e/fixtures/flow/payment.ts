import type { Page } from "@playwright/test";
import type { CreditBalanceInput, CreditPlanServer, CreditState } from "./creditStates";

/**
 * Paying for credits happens in the system browser: the app asks the local server for a payment-page address, opens it, and reads the plan
 * again when the window gets focus back. This file stands in for the two ends of that: the address, and the window coming back.
 */
export const PAYMENT_URL = "https://pay.example.test/account/plan?intent=addon";

export interface ExternalOpens {
  /** The addresses the app asked the system browser (window.open) to open, in order. */
  opened(): Promise<string[]>;
}

/** Answer POST /api/credit-plan/link with a payment address and record what the app opens; the window itself never opens. */
export async function servePaymentLink(page: Page, url: string = PAYMENT_URL): Promise<ExternalOpens> {
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ json: { url } }));
  await page.addInitScript(() => {
    const record = window as unknown as { __flowOpened: string[] };
    record.__flowOpened = [];
    window.open = (target) => { record.__flowOpened.push(String(target)); return {} as Window; };
  });
  return { opened: () => page.evaluate(() => (window as unknown as { __flowOpened: string[] }).__flowOpened) };
}

/**
 * The user comes back from the payment page: the credit-plan answer changes to `next` and the window gets focus and visibility back, the two
 * events the app reads the plan again on. Resolves once the page has made that read (the server's read count went up), so a spec can look at
 * the screen without waiting on a timer.
 */
export async function returnFromPayment(page: Page, server: CreditPlanServer, next: CreditState = "ready", balance?: CreditBalanceInput): Promise<void> {
  const before = server.reads();
  server.set(next, balance);
  // Listen before the events go out: the read can be answered before the next line runs.
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/credit-plan" && server.reads() > before);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await read;
}
