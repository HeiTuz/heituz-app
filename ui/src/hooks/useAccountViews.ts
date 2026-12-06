import { useMemo } from "react";
import { accountViewsOf, type AccountViews } from "../lib/accountConnection";
import { useGrokStatus } from "./useGrokStatus";
import { useOAuthStatus } from "./useOAuthStatus";

/**
 * The state of the connected accounts, for any screen. It reads the two shared status polls (nothing new is requested) and turns them
 * into the one account view every screen uses (lib/accountConnection.ts), so the settings block, the home screen and the create
 * form cannot disagree.
 */
export function useAccountViews(): AccountViews {
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  return useMemo(() => accountViewsOf(oauth, grok), [oauth, grok]);
}
