/**
 * Tells screens that keep their own copy of the history (the library's by-session lists) which files just left it, so they can
 * drop them too. The store's `history` is the date list's source and updates itself; this is for the lists that do not read it.
 */
type Listener = (filenames: ReadonlySet<string>) => void;

const listeners = new Set<Listener>();
const restorationListeners = new Set<() => void>();

export const historyRemoval = {
  subscribeRestored(listener: () => void): () => void {
    restorationListeners.add(listener);
    return () => { restorationListeners.delete(listener); };
  },
  announceRestored(): void {
    for (const listener of [...restorationListeners]) listener();
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  announce(filenames: Iterable<string>): void {
    const removed = new Set(filenames);
    if (removed.size === 0) return;
    for (const listener of [...listeners]) listener(removed);
  },
};
