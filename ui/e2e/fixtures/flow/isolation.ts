import { expect, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../_origin";

/**
 * What every flow spec starts from: no request leaves the offline preview server, and the browser holds the preferences a returning user
 * would have unless the spec says otherwise. The flow fixtures answer the account, credit and plan endpoints by page.route, so nothing
 * here (or in the files next to it) reaches a provider, a sign-in or a payment page.
 */
export interface FlowPreferences {
  readonly locale?: "ko" | "en" | "zh-Hans" | "zh-Hant";
  /** The first-run welcome was closed with "later" (the stored value a returning user has). Default true; a first-run spec passes false. */
  readonly onboardingDismissed?: boolean;
  /** The work defaults dialog was seen. Default true. */
  readonly workSettingsSeen?: boolean;
  /** The per-run credit ceiling the user set, in credits. Absent: the default (10% of the monthly grant) applies. */
  readonly runCap?: number;
}

/** Refuse everything that is not the preview server: a stray provider, sign-in or payment call fails loudly instead of leaving the machine. */
export async function isolateNetwork(page: Page): Promise<void> {
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === E2E_ORIGIN ? route.fallback() : route.abort()));
}

/** Seed the browser's local storage before the first script of every page load. */
export async function seedPreferences(page: Page, preferences: FlowPreferences = {}): Promise<void> {
  const { locale = "ko", onboardingDismissed = true, workSettingsSeen = true, runCap } = preferences;
  await page.addInitScript((seed) => {
    localStorage.setItem("imggen2.locale", seed.locale);
    if (seed.onboardingDismissed) localStorage.setItem("imggen2.onboardingDismissed", "1");
    if (seed.workSettingsSeen) localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    if (seed.runCap !== undefined) localStorage.setItem("imggen2.runCreditCap.v1", String(seed.runCap));
  }, { locale, onboardingDismissed, workSettingsSeen, runCap });
}

/** The page may only talk to the offline preview server; the server says so itself. Call once before the first goto. */
export async function assertOfflinePreview(page: Page): Promise<void> {
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
}

/** isolateNetwork, seedPreferences and assertOfflinePreview in one call: what a flow spec's beforeEach needs. */
export async function prepareFlowPage(page: Page, preferences: FlowPreferences = {}): Promise<void> {
  await isolateNetwork(page);
  await seedPreferences(page, preferences);
  await assertOfflinePreview(page);
}
