import { create } from "zustand";
import type { FirstRunState, ImageAccountState } from "../lib/accountStatus";
import { ONBOARDING_DISMISSED_STORAGE_KEY } from "./persistenceRegistry";

/**
 * Where the person is in the first-run welcome (plan v2 2.5 item 3). The only thing kept on the device is the old "skip" of the
 * welcome: `imggen2.onboardingDismissed === "1"` reads as `skippedForever`, and that includes everyone who once chose an account
 * (the old welcome wrote the same value for both). There is no new key and no alias. Every other state lives in memory.
 *
 *   unknown          nothing is known yet; the welcome may open when nothing is connected
 *   skipForever()    "later": written to the device, the welcome does not open again
 *   skipSession()    Escape or a click outside: this page load only
 *   startConnecting() an account was chosen; nothing is written
 *   noteConnected()  connecting, and the image account came up
 *   noteConnectAbandoned() connecting, and the settings closed or the login failed without a connection: the welcome stays closed
 *                    for this session and the home and shell cards take over
 *   noteImageState() the page load saw no account connected and then one come up, by whatever way (the welcome, the home card, the settings,
 *                    after "later"): the same card follows. A connection that was there from the start never shows it.
 *   finishNextStep() the card that follows a first connection (components/shell/ConnectedNextStep.tsx) was used: it is not shown again
 *
 * The welcome (OnboardingPopup), the login button and that card call these. Nothing but "later" is written to the device.
 */
export interface FirstRunStore {
  readonly firstRun: FirstRunState;
  /** The card after a first connection was used this session. Memory only. */
  readonly nextStepDone: boolean;
  /** This page load has read "no account connected" (a settled reading, not "still checking"). Memory only. */
  readonly unconnectedSeen: boolean;
  skipForever(): void;
  skipSession(): void;
  startConnecting(): void;
  noteConnected(): void;
  noteConnectAbandoned(): void;
  noteImageState(state: ImageAccountState): void;
  finishNextStep(): void;
}

/** What the device says: the old skip is "1". An unreadable store (private window, no storage at all) says nothing was skipped. */
export function readFirstRunInitial(): FirstRunState {
  try {
    return localStorage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY) === "1" ? "skippedForever" : "unknown";
  } catch {
    return "unknown";
  }
}

const undecided = (state: FirstRunState): boolean => state === "unknown" || state === "notConnected";

export const useFirstRunStore = create<FirstRunStore>()((set, get) => ({
  firstRun: readFirstRunInitial(),
  nextStepDone: false,
  unconnectedSeen: false,
  skipForever() {
    try {
      localStorage.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, "1");
    } catch {
      /* the skip holds for this page load even when it cannot be remembered */
    }
    set({ firstRun: "skippedForever" });
  },
  skipSession() {
    if (undecided(get().firstRun)) set({ firstRun: "skippedSession" });
  },
  startConnecting() {
    const current = get().firstRun;
    if (current !== "connecting" && current !== "connected") set({ firstRun: "connecting" });
  },
  noteConnected() {
    if (get().firstRun === "connecting") set({ firstRun: "connected" });
  },
  noteConnectAbandoned() {
    if (get().firstRun === "connecting") set({ firstRun: "skippedSession" });
  },
  noteImageState(state) {
    if (state === "notConnected") {
      if (!get().unconnectedSeen) set({ unconnectedSeen: true });
      return;
    }
    if (state !== "connected" || !get().unconnectedSeen) return;
    const current = get().firstRun;
    set({ unconnectedSeen: false, firstRun: current === "connecting" ? current : "connected" });
  },
  finishNextStep() {
    set({ nextStepDone: true });
  },
}));
