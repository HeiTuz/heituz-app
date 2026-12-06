/**
 * The key a client may name a classic request with (`Idempotency-Key` header or `idempotencyKey` body field).
 * It used to be the primary key of a table of its own with a 24-hour life; it is now stored on the run in the ledger
 * (`runs.idempotency_key`), and a repeat is recognized the same way a repeated request id is (see submit.ts).
 */

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,255}$/;

export class IdempotencyKeyInvalid extends Error {}

/**
 * Reads the key from the header or the body. The header wins when both are present, and a mismatch is an error rather
 * than a silent choice: a client that disagrees with itself has a bug, and guessing which half is right would hide it.
 */
export function readIdempotencyKey(headerValue: unknown, bodyValue: unknown): string | null {
  const header = typeof headerValue === "string" ? headerValue.trim() : null;
  const body = typeof bodyValue === "string" ? bodyValue.trim() : null;
  if (header && body && header !== body) throw new IdempotencyKeyInvalid("Idempotency-Key header and body idempotencyKey disagree");
  const key = header || body;
  if (!key) return null;
  if (!KEY_PATTERN.test(key)) throw new IdempotencyKeyInvalid("Idempotency-Key must be 1-255 chars of [A-Za-z0-9_.:-]");
  return key;
}
