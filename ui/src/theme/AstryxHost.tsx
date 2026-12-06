import { useSyncExternalStore, type ComponentType, type ReactNode } from "react";

// Static and tiny: it never imports astryx. main.tsx wraps all three render paths (LanConnecting, LanSignIn, App) in it, so
// once the astryx provider is installed it stays mounted across sign-in <-> app switches. astryx's root <Theme> clears
// html[data-theme] and html[data-astryx-theme] when it unmounts, so it must never unmount: this host keeps it for good.
// Before the provider is installed (the sign-in entry chunk) the host renders the children as they are, with no astryx code.
// A React root outside the app's tree (a dialog opened in a root of its own) uses `detached`: the provider for such a root carries the
// context but not a second root <Theme> (see DetachedAstryxProvider), so it can mount and unmount without touching <html>.

type ProviderComponent = ComponentType<{ children: ReactNode }>;

let provider: ProviderComponent | null = null;
let detachedProvider: ProviderComponent | null = null;
const listeners = new Set<() => void>();

/** Called once from main.tsx after the lazy AstryxProvider module has loaded. */
export function installAstryxProvider(next: ProviderComponent, nextDetached?: ProviderComponent): void {
  const detached = nextDetached ?? null;
  if (provider === next && detachedProvider === detached) return;
  provider = next;
  detachedProvider = detached;
  for (const listener of listeners) listener();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function AstryxHost({ children, detached = false }: { children: ReactNode; detached?: boolean }) {
  const Provider = useSyncExternalStore(subscribe, () => (detached ? detachedProvider : provider), () => null);
  return Provider ? <Provider>{children}</Provider> : <>{children}</>;
}
