import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge } from "../lib/desktopShell";
import { getMpwBundle, revertMpwBundle, saveMpwAutoUpdate, type MpwBundleView } from "../lib/mpwBundle";

export interface MpwBundleModel {
  /** Null until the server has answered. */
  bundle: MpwBundleView | null;
  readFailed: boolean;
  /** The last change was refused or failed; what is shown is what the server still holds. */
  saveFailed: boolean;
  /** The last revert went through. */
  reverted: boolean;
  setAutoUpdate: (enabled: boolean) => Promise<void>;
  revert: () => Promise<void>;
  /**
   * Restarts the server through the desktop app. Null in a browser, where only starting the app again applies a change,
   * and while the app works with a server another program started (`guest`), which it refuses to restart.
   */
  restart: (() => Promise<void>) | null;
  /** The desktop app is attached to a server another program started. */
  guest: boolean;
  /** The restart asked for here did not happen. */
  restartFailed: boolean;
}

/** The status the server answers and whose server it is, read again after each change the page asks for. */
function useMpwBundleStatus() {
  const [bundle, setBundle] = useState<MpwBundleView | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [guest, setGuest] = useState(false);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    // Read together, so the first rows shown already know whose server this is; an app that cannot say is taken as its owner.
    const [next, server] = await Promise.all([
      getMpwBundle().then((value) => value, () => null),
      desktopBridge()?.getStatus?.().then((value) => value, () => null),
    ]);
    if (!alive.current) return;
    if (server) setGuest(server.ownership === "guest");
    setReadFailed(next === null);
    if (next) setBundle(next);
  }, []);

  useEffect(() => {
    alive.current = true;
    // The app can take a guest's place, or find one, while the page is open.
    const unsubscribe = desktopBridge()?.onStatus?.((server) => { if (alive.current) setGuest(server.ownership === "guest"); });
    void reload();
    return () => { alive.current = false; unsubscribe?.(); };
  }, [reload]);

  return { bundle, setBundle, readFailed, guest, alive, reload };
}

/** Settings > MPW: the release in use and the update switch. The server owns every value; each change answers with the status again. */
export function useMpwBundle(): MpwBundleModel {
  const { bundle, setBundle, readFailed, guest, alive, reload } = useMpwBundleStatus();
  const [saveFailed, setSaveFailed] = useState(false);
  const [reverted, setReverted] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);

  const change = useCallback(async (run: () => Promise<MpwBundleView>, isRevert: boolean) => {
    const next = await run().then((value) => value, () => null);
    if (!alive.current) return;
    setSaveFailed(next === null);
    setReverted(isRevert && next !== null);
    if (next) setBundle(next);
  }, [alive, setBundle]);

  const setAutoUpdate = useCallback((enabled: boolean) => change(() => saveMpwAutoUpdate(enabled), false), [change]);
  const revert = useCallback(() => change(revertMpwBundle, true), [change]);

  const restartServer = desktopBridge()?.restartServer;
  const restart = useCallback(async () => {
    // Declining the app's own question (work in progress) resolves and is no failure; a refusal or a failed restart rejects.
    const done = await restartServer?.().then(() => true, () => false);
    if (alive.current) setRestartFailed(done === false);
    await reload();
  }, [alive, restartServer, reload]);

  return { bundle, readFailed, saveFailed, reverted, setAutoUpdate, revert, restart: restartServer && !guest ? restart : null,
    guest: Boolean(restartServer) && guest, restartFailed };
}
