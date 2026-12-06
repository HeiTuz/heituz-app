import type { Page } from "@playwright/test";

/**
 * Which image accounts the app finds on this machine: ChatGPT and Grok are logins, Gemini is an API key. The three endpoints the account
 * surfaces read (`/api/oauth/status`, `/api/grok/status`, `/api/keys/status`) answer for the combination; nothing else is touched.
 */
export interface ImageAccounts {
  readonly chatgpt: boolean;
  readonly grok: boolean;
  readonly geminiKey: boolean;
}

export const IMAGE_ACCOUNT_COMBOS = {
  none: { chatgpt: false, grok: false, geminiKey: false },
  chatgpt: { chatgpt: true, grok: false, geminiKey: false },
  grok: { chatgpt: false, grok: true, geminiKey: false },
  chatgptGrok: { chatgpt: true, grok: true, geminiKey: false },
  geminiKey: { chatgpt: false, grok: false, geminiKey: true },
  all: { chatgpt: true, grok: true, geminiKey: true },
} as const satisfies Record<string, ImageAccounts>;
export type ImageAccountCombo = keyof typeof IMAGE_ACCOUNT_COMBOS;

const auth = (provider: "gpt" | "grok", loggedIn: boolean) => ({
  provider, loggedIn, health: loggedIn ? "healthy" : "not_logged_in", refreshable: loggedIn,
});
const keyEntry = (configured: boolean) => ({ configured, valid: configured, source: configured ? "config" : "none", maskedKey: configured ? "AIza••••fixture" : null });

/** The three status bodies for a combination, in the shape the app's pollers read. */
export function imageAccountBodies(accounts: ImageAccounts) {
  const keys = Object.fromEntries(["openai", "xai", "gemini", "vertex", "atlascloud", "minimax", "nai"].map((id) => [id, keyEntry(id === "gemini" && accounts.geminiKey)]));
  return {
    oauth: { status: accounts.chatgpt ? "ready" : "auth_required", models: accounts.chatgpt ? ["gpt-6-luna"] : [], auth: auth("gpt", accounts.chatgpt), grokAuth: auth("grok", accounts.grok) },
    grok: accounts.grok
      ? { status: "ready", models: ["grok-imagine-image-2.0"], auth: auth("grok", true) }
      : { status: "offline", reason: "login_required", auth: auth("grok", false) },
    keys: { ...keys, geminiAuthMode: "apikey" },
  };
}

/** Answer the account status endpoints for a combination (a name from IMAGE_ACCOUNT_COMBOS or the three flags). */
export async function serveImageAccounts(page: Page, accounts: ImageAccountCombo | ImageAccounts): Promise<void> {
  const bodies = imageAccountBodies(typeof accounts === "string" ? IMAGE_ACCOUNT_COMBOS[accounts] : accounts);
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: bodies.oauth }));
  await page.route("**/api/grok/status", (route) => route.fulfill({ json: bodies.grok }));
  await page.route("**/api/keys/status", (route) => route.fulfill({ json: bodies.keys }));
}
