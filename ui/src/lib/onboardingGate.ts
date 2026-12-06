import { useSyncExternalStore } from "react";
import type { GrokStatus } from "../hooks/useGrokStatus";
import type { KeyStatus } from "../hooks/useKeyStatus";
import type { OAuthStatus } from "../types";

/** What decides whether the first-run welcome shows. Every status is null until the server has answered it. */
export interface OnboardingGateInput {
  readonly dismissed: boolean;
  readonly hiddenForNow: boolean;
  readonly settingsOpen: boolean;
  readonly oauth: OAuthStatus | null;
  readonly grok: GrokStatus | null;
  readonly keyStatus: KeyStatus | null | undefined;
}

/**
 * The rule the welcome followed before the first-run store: it shows only when nothing is signed in anywhere (ChatGPT, Grok and the
 * Gemini keys alike), until the user skips it or picks an account. The welcome now decides with `onboardingShouldOpen`
 * (lib/accountStatus.ts) over `useFirstRunStore`; this stays as the oracle tests/account-status-model.test.ts proves that one equal to.
 */
export function onboardingOpenOf(input: OnboardingGateInput): boolean {
  const { oauth, grok, keyStatus } = input;
  if (input.dismissed || input.hiddenForNow || input.settingsOpen) return false;
  if (oauth === null || grok === null || keyStatus == null) return false;
  const oauthSignedOut = oauth.status === "auth_required" || oauth.status === "offline";
  const grokSignedOut = grok.status === "offline" || grok.status === "error";
  const geminiSignedOut = !keyStatus.gemini?.configured && !keyStatus.vertex?.configured;
  return oauthSignedOut && grokSignedOut && geminiSignedOut;
}

/**
 * Whether the welcome is on screen right now, for the screens underneath it. The first run shows the welcome and the home screen's
 * "account needed" card at once, and both ask for the same thing; the card stands aside while the welcome is up and comes back
 * when it goes (skip, Escape, a choice). The welcome keeps this up to date (it is the only writer).
 */
let visible = false;
const listeners = new Set<() => void>();

export function isOnboardingVisible(): boolean {
  return visible;
}

export function setOnboardingVisible(next: boolean): void {
  if (next === visible) return;
  visible = next;
  for (const listener of [...listeners]) if (listeners.has(listener)) listener();
}

export function subscribeOnboardingVisible(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getOnboardingVisibleSnapshot(): boolean {
  return visible;
}

export function useOnboardingVisible(): boolean {
  return useSyncExternalStore(subscribeOnboardingVisible, getOnboardingVisibleSnapshot, getOnboardingVisibleSnapshot);
}
