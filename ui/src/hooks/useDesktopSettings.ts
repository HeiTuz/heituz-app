import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge } from "../lib/desktopShell";
import type { DesktopInfo, DesktopPhoneState, DesktopServerStatus, DesktopSettingsValues } from "../lib/desktopSettings";

export interface DesktopSettingsModel {
  settings: DesktopSettingsValues | null;
  status: DesktopServerStatus | null;
  phone: DesktopPhoneState | null;
  info: DesktopInfo | null;
  /** Saved values the running server has not picked up yet (port, node, folders): they apply at the next start. */
  restartPending: boolean;
  /** A settings read is in progress. */
  loading: boolean;
  /** The last settings read was refused or failed. */
  readFailed: boolean;
  reload: () => Promise<void>;
  /** The last change was refused or failed; the values shown are the ones the main process still holds. */
  saveFailed: boolean;
  save: (patch: Partial<DesktopSettingsValues>) => Promise<void>;
  /** The last phone change was declined in the main process's native question, so nothing changed. */
  phoneDeclined: boolean;
  setPhoneAccess: (enabled: boolean) => Promise<void>;
  rotatePhoneToken: () => Promise<void>;
  /** The token itself, asked of the main process (which asks the user first); null when it was not given. */
  revealPhoneToken: () => Promise<string | null>;
  restartNow: () => Promise<void>;
  /** Replace a server another program started with the bundled one (the main process asks first). */
  switchToBundled: () => Promise<void>;
}

type Setter<T> = (value: T) => void;

/** Resolves to the call's answer, or null when there is no such call or it was refused; a refusal is reported through `onFailure`. */
async function answer<T>(call: Promise<T> | undefined, onFailure: (failed: boolean) => void): Promise<T | null> {
  if (!call) return null;
  try {
    const value = await call;
    onFailure(false);
    return value;
  } catch {
    onFailure(true);
    return null;
  }
}

function useDesktopSettingsRead() {
  const [settings, setSettings] = useState<DesktopSettingsValues | null>(null);
  const [loading, setLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const requestId = useRef(0);

  const reload = useCallback(async () => {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    setLoading(true);
    setReadFailed(false);
    const bridge = desktopBridge();
    const call = bridge?.getSettings?.();
    const next = await call?.then((value) => value, () => null);
    if (requestId.current !== currentRequest) return;
    if (next) setSettings(next);
    setReadFailed(!next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    return () => { requestId.current += 1; };
  }, [reload]);

  return { settings, setSettings, loading, readFailed, reload };
}

/** What the main process says now: loaded once, then refreshed when the server status changes. */
function useDesktopSnapshot() {
  const { settings, setSettings, loading, readFailed, reload } = useDesktopSettingsRead();
  const [status, setStatus] = useState<DesktopServerStatus | null>(null);
  const [phone, setPhone] = useState<DesktopPhoneState | null>(null);
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [restartPending, setRestartPending] = useState(false);

  const refreshPending = useCallback(async () => {
    const keys = await desktopBridge()?.getPendingRestart?.().catch(() => []);
    setRestartPending((keys?.length ?? 0) > 0);
  }, []);
  const refreshPhone = useCallback(async () => {
    const next = await desktopBridge()?.getPhoneState?.().catch(() => null);
    if (next) setPhone(next);
  }, []);

  useEffect(() => {
    const bridge = desktopBridge();
    let alive = true;
    const keep = <T,>(set: Setter<T>) => (value: T | null | undefined) => { if (alive && value) set(value); };
    void bridge?.getStatus?.().then(keep(setStatus), () => {});
    void bridge?.getInfo?.().then(keep(setInfo), () => {});
    void refreshPhone();
    void refreshPending();
    const unsubscribe = bridge?.onStatus?.((next) => {
      if (!alive) return;
      setStatus(next);
      void refreshPhone();
      void refreshPending();
    });
    return () => { alive = false; unsubscribe?.(); };
  }, [refreshPhone, refreshPending]);

  return { settings, setSettings, status, phone, setPhone, info, restartPending, refreshPending, loading, readFailed, reload };
}

/** The main process owns every value here; this keeps one copy for the section and re-reads after each change. */
export function useDesktopSettings(): DesktopSettingsModel {
  const { settings, setSettings, status, phone, setPhone, info, restartPending, refreshPending, loading, readFailed, reload } = useDesktopSnapshot();
  const [saveFailed, setSaveFailed] = useState(false);
  const [phoneDeclined, setPhoneDeclined] = useState(false);

  const save = useCallback(async (patch: Partial<DesktopSettingsValues>) => {
    // The main process validates the patch; what it returns is the truth (a value it refuses, such as a port out of range, stays as it was).
    const next = await answer(desktopBridge()?.saveSettings?.(patch), setSaveFailed);
    if (next) setSettings(next);
    await refreshPending();
  }, [refreshPending, setSettings]);

  const takePhone = useCallback((next: DesktopPhoneState | null) => {
    setPhoneDeclined(next?.declined === true);
    if (next) setPhone(next);
  }, [setPhone]);

  const setPhoneAccess = useCallback(async (enabled: boolean) => {
    takePhone(await answer(desktopBridge()?.setPhoneAccess?.(enabled), setSaveFailed));
  }, [takePhone]);

  const rotatePhoneToken = useCallback(async () => {
    takePhone(await answer(desktopBridge()?.rotatePhoneToken?.(), setSaveFailed));
  }, [takePhone]);

  const revealPhoneToken = useCallback(() => answer(desktopBridge()?.revealPhoneToken?.(), setSaveFailed), []);

  const restartNow = useCallback(async () => {
    await answer(desktopBridge()?.restartServer?.(), setSaveFailed);
    await refreshPending();
  }, [refreshPending]);

  const switchToBundled = useCallback(async () => {
    await answer(desktopBridge()?.useBundledServer?.(), setSaveFailed);
  }, []);

  return { settings, status, phone, info, restartPending, loading, readFailed, reload, saveFailed, phoneDeclined, save, setPhoneAccess, rotatePhoneToken, revealPhoneToken, restartNow, switchToBundled };
}
