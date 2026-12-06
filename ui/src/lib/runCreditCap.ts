import { create } from "zustand";

/**
 * The ceiling on the credits one run may spend, set by the user (decision 23). Nothing set means the default: 10% of the monthly
 * grant of the plan (creditPlanModel.runCapOf). The setting lives in this browser only: a per-viewer convenience, not an account fact.
 */
const KEY = "imggen2.runCreditCap.v1";

export function loadRunCap(): number | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    const value = raw === null ? NaN : Number(raw);
    return Number.isSafeInteger(value) && value >= 1 ? value : null;
  } catch {
    return null;
  }
}

function saveRunCap(value: number | null): void {
  try {
    if (value === null) window.localStorage.removeItem(KEY); else window.localStorage.setItem(KEY, String(value));
  } catch { /* storage blocked: the setting then lasts until the page is closed */ }
}

interface RunCapState {
  /** Null: use the default. */
  readonly stored: number | null;
  readonly set: (value: number | null) => void;
}

export const useRunCap = create<RunCapState>((set) => ({
  stored: loadRunCap(),
  set: (value) => { saveRunCap(value); set({ stored: value }); },
}));
