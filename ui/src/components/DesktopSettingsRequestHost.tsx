import { useEffect } from "react";
import { desktopBridge } from "../lib/desktopShell";
import { navigateGuarded } from "../lib/navigate";

/** One claim per page load, so a StrictMode remount cannot consume the request and then drop it. */
let firstClaim: Promise<boolean> | null = null;

/**
 * Cmd+, and the tray's "Settings" ask the app window for its Settings, desktop block. The request is pushed to a page that is
 * already up and kept for one that is still loading, which claims it when it mounts.
 */
export function DesktopSettingsRequestHost() {
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.claimSettingsRequest) return;
    let alive = true;
    const open = () => { void navigateGuarded("settings", "desktop"); };
    firstClaim ??= bridge.claimSettingsRequest().catch(() => false);
    void firstClaim.then((requested) => { if (alive && requested) open(); });
    const unsubscribe = bridge.onSettingsRequest?.(() => {
      open();
      void bridge.claimSettingsRequest?.().catch(() => {});
    });
    return () => { alive = false; unsubscribe?.(); };
  }, []);
  return null;
}
