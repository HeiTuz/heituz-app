import { useSyncExternalStore } from "react";
import { getOAuthStatus } from "../lib/api";
import { createSharedPoller } from "../lib/sharedPoller";
import { ACCOUNT_CHANGED_EVENT } from "../lib/accountConnection";
import type { OAuthStatus } from "../types";

/** Fired by the Switch Account card when a login completes, so status updates without a reload. */
export const OAUTH_CHANGED_EVENT = ACCOUNT_CHANGED_EVENT;

const STARTING_POLL_MS = 3000;
const NOT_READY_POLL_MS = 15000;
/**
 * A connected account is looked at again now and then: a login can end while the app stays open (the account revoked it, a password
 * changed), and the screens must not keep saying "connected" until the next failed generation says otherwise.
 */
const READY_RECHECK_MS = 5 * 60 * 1000;

// One poller for every component that shows the login status. A login from the CLI or another tab also has to show up, so a
// not-ready proxy keeps being checked, just slower than a starting one. A failed read shows no status and waits longer each time.
const oauthStatus = createSharedPoller<OAuthStatus>({
  read: getOAuthStatus,
  after: (data) => (data.status === "starting" ? STARTING_POLL_MS : data.status === "ready" ? READY_RECHECK_MS : NOT_READY_POLL_MS),
  retryBase: NOT_READY_POLL_MS,
  onError: () => null,
  refreshOn: [OAUTH_CHANGED_EVENT],
});

export function useOAuthStatus(): OAuthStatus | null {
  return useSyncExternalStore(oauthStatus.subscribe, oauthStatus.getSnapshot, oauthStatus.getSnapshot).data;
}
