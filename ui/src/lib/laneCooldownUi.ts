import { create } from "zustand";
import { ACCOUNT_CHANGED_EVENT } from "./accountConnection";

export interface LaneRequestIdentity { readonly provider: string; readonly epoch: number }
export const useLaneCooldownState = create<{ until: Record<string, number>; epoch: number }>(() => ({ until: {}, epoch: 0 }));
export const captureLaneRequest = (provider: string): LaneRequestIdentity => ({ provider, epoch: useLaneCooldownState.getState().epoch });
export const resetLaneCooldownUi = () => useLaneCooldownState.setState((state) => ({ until: {}, epoch: state.epoch + 1 }));

export function recordLaneCooldown(error: unknown, identity: LaneRequestIdentity, now = Date.now()): void {
  if (!error || typeof error !== "object" || !["oauth", "grok", "grok-api"].includes(identity.provider)) return;
  if ("outcome" in error && error.outcome === "unknown") return;
  const code = "rawCode" in error ? error.rawCode : "code" in error ? error.code : null;
  const delay = "retryAfterMs" in error ? error.retryAfterMs : null;
  if (!["LANE_COOLDOWN", "OAUTH_RATE_LIMITED", "GROK_RATE_LIMITED", "GROK_USAGE_EXHAUSTED"].includes(String(code))) return;
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay <= 0) return;
  useLaneCooldownState.setState((state) => identity.epoch !== state.epoch ? state : {
    until: { ...state.until, [identity.provider]: Math.max(state.until[identity.provider] ?? 0, now + delay) },
  });
}

export function laneCooldownRemaining(provider: string, now = Date.now()): number {
  return Math.max(0, (useLaneCooldownState.getState().until[provider] ?? 0) - now);
}

if (typeof window !== "undefined") window.addEventListener(ACCOUNT_CHANGED_EVENT, resetLaneCooldownUi);
