import { useSyncExternalStore } from "react";

/** Whether the consent screen for a newer version of the beta terms is up. A request the cloud refused for a missing consent opens it; the session stays signed in. */
let open = false;
const listeners = new Set<() => void>();
const set = (value: boolean): void => { if (open === value) return; open = value; listeners.forEach((l) => l()); };

export const openCloudConsent = (): void => set(true);
export const isCloudConsentOpen = (): boolean => open;
export const closeCloudConsent = (): void => set(false);
export const useCloudConsentOpen = (): boolean =>
  useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, isCloudConsentOpen, isCloudConsentOpen);
