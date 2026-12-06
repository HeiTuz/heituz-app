/**
 * Local in-flight entries whose lifecycle a client-side follower owns. A form run (a template run) is followed in the run ledger
 * and its entry is removed when that follower ends, so the server-side job poll must neither judge it gone nor take it over: the
 * server has no job under the run's request id until the steps before the image step (MPW) are over.
 */
const owned = new Set<string>();

export const ownInflight = (id: string): void => { owned.add(id); };
export const disownInflight = (id: string): void => { owned.delete(id); };
export const isInflightOwned = (id: string): boolean => owned.has(id);
