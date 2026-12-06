import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/run/canonical.js";

/**
 * Who a classic request is, for the hold and for recognizing a repeat.
 *
 * The classic routes (generate, edit, multimode, layers) have no node to lock on. What stands in for the node is the
 * request's *intent*: a hash of everything that decides what image is asked for - the surface, the session, the
 * prompt, the normalized options and the digests of every input image - and nothing that only says who asks or how
 * the answer is delivered (ids, `async`, how many images, the composer's own bookkeeping).
 *
 *   - Two requests with the same intent are the same wish. If the earlier one may have been billed and its outcome is
 *     not known, the later one is refused until the user looks again or explicitly decides to pay once more (I1).
 *   - Changing the prompt or an option is a new wish: its intent is different, so it is not held by the earlier one.
 *     That is the price of a scope narrow enough not to lock the whole composer for a single lost answer. The classic
 *     screen keeps showing the unresolved attempt until the user deals with it, and the server refuses its exact repeat.
 *   - The count is not part of the intent: "one more of this" is held by an earlier unknown four-image request.
 */

export type ClassicSurface = "generate" | "edit" | "multimode" | "layers";

/** Request fields that say who is asking or how the answer travels, or how many, and so are not the wish itself. */
const NOT_PART_OF_THE_INTENT = new Set([
  "requestId", "clientNodeId", "supersedesAttemptId", "supersedesAttemptIds", "async", "idempotencyKey",
  "n", "maxImages", "composerPrompt", "composerInsertedPrompts",
]);

/** Fields that carry image bytes (data URLs or base64): only their digest is part of the intent. */
const IMAGE_FIELDS = new Set(["image", "mask", "providerUrl"]);

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** A bare base64 payload (what the app sends for references) is the same image as the data URL that wraps it (what the CLI sends). */
// The length floor stays out of the pattern: V8 runs a counted `{64,}` with a backtrack stack, which overflows on a
// multi-megabyte reference (an uncompressed phone PNG), while a plain `+` loop does not.
const BARE_BASE64 = /^[A-Za-z0-9+/\s]+={0,2}$/;
const BARE_BASE64_MIN_CHARS = 64;

function digestOfInput(entry: unknown): string {
  if (typeof entry !== "string") return `json:${sha256(canonicalJson(entry))}`;
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(entry);
  if (match) return `sha256:${sha256(Buffer.from(match[1]!, "base64"))}`;
  if (entry.length >= BARE_BASE64_MIN_CHARS && BARE_BASE64.test(entry)) return `sha256:${sha256(Buffer.from(entry, "base64"))}`;
  // A bare base64 string and a plain URL are both digested as text: the same input gives the same digest.
  return `text:${sha256(entry)}`;
}

/**
 * What the routes resolve from the body (defaults applied, aliases settled). When the server has resolved them, they stand in
 * for what the body said, so a client that spells out a default and one that leaves it out are asking for the same thing.
 */
const RESOLVED_BY_THE_ROUTE = new Set([
  "provider", "model", "imageToolModel", "reasoningEffort", "size", "quality", "format", "moderation", "mode", "webSearchEnabled",
  "backgroundPreset", "storyboard", "prompt",
]);

/** The normalized description of a classic request (surface included). */
export function classicIntentBody(surface: ClassicSurface, body: Record<string, unknown>, resolved?: Record<string, unknown>): Record<string, unknown> {
  const intent: Record<string, unknown> = { surface };
  for (const [key, value] of Object.entries(body)) {
    if (NOT_PART_OF_THE_INTENT.has(key) || value === undefined || value === null) continue;
    if (resolved && RESOLVED_BY_THE_ROUTE.has(key)) continue;
    if (key === "prompt" && typeof value === "string") intent[key] = value.trim();
    else if (key === "references" && Array.isArray(value)) intent[key] = value.map((entry) => digestOfInput(entry));
    else if (IMAGE_FIELDS.has(key)) intent[key] = digestOfInput(value);
    else intent[key] = value;
  }
  if (resolved) {
    for (const [key, value] of Object.entries(resolved)) {
      if (value === undefined || value === null) continue;
      intent[`resolved.${key}`] = key === "prompt" && typeof value === "string" ? value.trim() : value;
    }
  }
  return intent;
}

/** `gi-` and 32 hex digits: the node id of a classic request in the ledger. */
export function classicIntentKey(surface: ClassicSurface, body: Record<string, unknown>, resolved?: Record<string, unknown>): string {
  return `gi-${sha256(canonicalJson({ v: resolved ? 2 : 1, classic: classicIntentBody(surface, body, resolved) })).slice(0, 32)}`;
}

/**
 * The request id a caller that has no id of its own (the CLI) uses: the intent and the count together, so the same
 * command is the same request and a different count is a different one.
 */
export function classicRequestKey(surface: ClassicSurface, body: Record<string, unknown>, count: number): string {
  return `gc-${sha256(canonicalJson({ v: 1, classic: classicIntentBody(surface, body), count })).slice(0, 32)}`;
}

/** The attempt ids a request names as "generate anew over these", from either field. */
export function supersedesIdsOf(body: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  if (typeof body.supersedesAttemptId === "string" && body.supersedesAttemptId) ids.add(body.supersedesAttemptId);
  if (Array.isArray(body.supersedesAttemptIds)) {
    for (const id of body.supersedesAttemptIds) if (typeof id === "string" && id) ids.add(id);
  }
  return [...ids];
}
