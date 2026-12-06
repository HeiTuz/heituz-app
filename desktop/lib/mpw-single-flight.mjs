import { createHash } from 'node:crypto';

/** A renderer abort discards its response; an old server may still be computing.
 * Retain that physical call until it settles, so retry cannot start it twice.
 * Keys are hashes, not persisted prompts. Distinct work is bounded, never queued.
 */
export function createMpwSingleFlight() {
  const pending = new Map();
  return async (body, policy, run, signal) => {
    signal?.throwIfAborted();
    const key = createHash('sha256').update(JSON.stringify([body, policy])).digest('hex');
    let promise = pending.get(key);
    if (!promise) {
      if (pending.size >= 16) throw Error('MPW_BUSY');
      promise = Promise.resolve().then(run).finally(() => pending.delete(key));
      pending.set(key, promise);
    }
    let abort;
    const canceled = new Promise((_, reject) => {
      abort = () => reject(new DOMException('Canceled', 'AbortError'));
      signal?.addEventListener('abort', abort, { once: true });
    });
    try {
      signal?.throwIfAborted();
      return await Promise.race([promise, canceled]);
    } finally { signal?.removeEventListener('abort', abort); }
  };
}
