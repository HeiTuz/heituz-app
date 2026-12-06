/**
 * One run at a time per action. Some actions spend credits or a provider's usage (video from a picture), and a button pressed
 * twice before the first answer arrives would send two requests. The guard turns the second press into nothing, and tells whoever draws the action
 * which ones are running, so a surface can show it busy.
 */
export interface InFlightGuard<K> {
  /** The keys that are running now. A new set on every change, so it can be held in state. */
  readonly running: () => ReadonlySet<K>;
  /**
   * Runs `task` for `key` unless one for that key has not finished: then it does nothing and resolves false. Resolves true when the task finished,
   * and rejects with the task's own error; the key is free again either way.
   */
  readonly run: (key: K, task: () => Promise<void>) => Promise<boolean>;
}

export function createInFlightGuard<K>(onChange: (running: ReadonlySet<K>) => void = () => undefined): InFlightGuard<K> {
  const active = new Set<K>();
  const snapshot = (): ReadonlySet<K> => new Set(active);
  return {
    running: snapshot,
    async run(key, task) {
      if (active.has(key)) return false;
      active.add(key);
      onChange(snapshot());
      try {
        await task();
        return true;
      } finally {
        active.delete(key);
        onChange(snapshot());
      }
    },
  };
}
