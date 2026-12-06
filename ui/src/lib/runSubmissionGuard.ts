/**
 * A run that was submitted and whose answer was lost.
 *
 * The server stores a run before it answers, so a POST that fails without an answer (the connection dropped, a gateway
 * gave up, the body could not be read) may have been accepted and billed. Pressing the button again would make a new request
 * id and send the same work a second time. The ledger knows by the old id, so that is asked first, and the node is not
 * submitted again until it has answered or enough time has passed for a request that never arrived.
 */

/** How long a request the ledger does not know may still be on its way before it is taken as never received. */
export const SUBMISSION_GRACE_MS = 30_000;

/** Whether a failed submission may still have reached the server: no answer at all, or an answer that says the server failed. */
export function isUnclearSubmitError(error: unknown): boolean {
  // fetch rejects with a TypeError when the connection drops; an answer with no readable body is made into one by the caller.
  if (error instanceof TypeError) return true;
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  // 5xx and 408 are a gateway or the server giving up, not the server refusing the request. An answer that names a code
  // is the app's own server speaking, and it says what happened to this request.
  return typeof status === "number" && (status >= 500 || status === 408) && typeof code !== "string";
}

/** Whether the ledger's silence about a guarded request is final: the request was never received. */
export const submissionNeverArrived = (at: number, now: number): boolean => now - at >= SUBMISSION_GRACE_MS;
