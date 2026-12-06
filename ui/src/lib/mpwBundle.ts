import { jsonFetch } from "./api-core";

/** What the server answers about the MPW it works with (`lib/mpw/bundle-status.ts`). */
export interface MpwBundleView {
  active: { version: string; origin: "bundled" | "updated" };
  bundled: { version: string };
  /** A downloaded release the next start takes. */
  pending: { version: string } | null;
  /** The saved state names a downloaded release, in use or waiting: what going back would drop. */
  downloaded: boolean;
  /** The release the next start is expected to work with; null when this server cannot tell (it started with updates off). */
  next: { version: string; origin: "bundled" | "updated" } | null;
  /** Null for a server that started with updates off as well: it checks nothing and reads no saved check. */
  lastCheck: { at: string; outcome: string } | null;
  /** `running`: this server started with updates on. `setting`: what the next start reads. `source: "env"` cannot be changed here. */
  autoUpdate: { running: boolean; setting: boolean; source: "env" | "file" | "default" };
  /** False while this build trusts no release key: nothing is fetched whatever the setting says. */
  keysReady: boolean;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function getMpwBundle(): Promise<MpwBundleView> {
  return (await jsonFetch<{ bundle: MpwBundleView }>("/api/mpw/bundle")).bundle;
}

export async function saveMpwAutoUpdate(enabled: boolean): Promise<MpwBundleView> {
  return (await jsonFetch<{ bundle: MpwBundleView }>("/api/mpw/bundle/auto-update", post({ enabled }))).bundle;
}

export async function revertMpwBundle(): Promise<MpwBundleView> {
  return (await jsonFetch<{ bundle: MpwBundleView }>("/api/mpw/bundle/revert", post({}))).bundle;
}

/** How the last check ended, in the three ways the settings tell apart. */
export function mpwCheckResult(outcome: string): "staged" | "current" | "failed" {
  if (outcome === "staged") return "staged";
  // An unchanged channel file and a channel behind this install are no failures: there is nothing newer to fetch.
  return outcome === "current" || outcome === "not-modified" || outcome === "version-older" ? "current" : "failed";
}

/**
 * Whether starting the app again changes which MPW it works with: the next start is expected to work with another
 * release than this run does. A release that waits with updates on; a downloaded release in use with updates switched
 * off, or after it was given up, whatever the switch says since.
 */
export function mpwRestartApplies(bundle: MpwBundleView): boolean {
  const { next, active } = bundle;
  return next !== null && (next.version !== active.version || next.origin !== active.origin);
}

/** The next start goes to another release than the one named as waiting: worth a part of its own in the status line. */
export function mpwNextStartShown(bundle: MpwBundleView): boolean {
  return mpwRestartApplies(bundle) && !(bundle.next?.origin === "updated" && bundle.next.version === bundle.pending?.version);
}

/** There is a downloaded release to give up, in use or waiting, and the setting is one this page can change. */
export function mpwRevertOffered(bundle: MpwBundleView): boolean {
  return bundle.autoUpdate.source !== "env" && bundle.downloaded;
}
