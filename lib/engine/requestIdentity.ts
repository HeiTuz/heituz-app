import { createHash, randomBytes } from "node:crypto";
import { canonicalJson } from "../../shared/run/canonical.js";

/**
 * Who a direct generation request is, for callers that have no saved graph (the CLI, an MCP client).
 *
 * The same command run twice must be the same request. Otherwise every repeat is a new run with a new random id, the
 * engine has nothing to recognise it by, and a command whose first run ended in doubt (the answer was lost, the
 * outcome is unknown) pays again each time it is tried. So the id is derived from what was asked for:
 *
 *   intent key   a hash of the session, the parent node, the prompt, the normalized options and the digests of the
 *                input images. It also serves as the client node id of the run, which is what the node lock and the
 *                "an earlier attempt is in doubt" hold are keyed on: every run of one intent is one node.
 *   request id   the intent key itself for the first and every identical repeat (the engine answers the existing run),
 *                or the key with a nonce when the caller explicitly asks for a new request.
 *
 * Both fit the request id alphabet the request logger and the KIE resume accept ([A-Za-z0-9._:-], 128 at most).
 */

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** Fields that say who is asking or how the answer is delivered, not what is asked for. */
const NOT_PART_OF_THE_INTENT = new Set(["requestId", "clientNodeId", "supersedesAttemptId", "async"]);

/**
 * The normalized description of a generation request: the body without ids and delivery flags, the prompt trimmed,
 * and every inline image replaced by its digest (the bytes decide, not how they were passed).
 */
export function intentOfBody(body: Record<string, unknown>): Record<string, unknown> {
  const intent: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (NOT_PART_OF_THE_INTENT.has(key) || value === undefined || value === null) continue;
    if (key === "prompt" && typeof value === "string") intent[key] = value.trim();
    else if (key === "references" && Array.isArray(value)) intent[key] = value.map((entry) => digestOfInput(entry));
    else intent[key] = value;
  }
  return intent;
}

function digestOfInput(entry: unknown): string {
  if (typeof entry !== "string") return `json:${sha256(canonicalJson(entry))}`;
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(entry);
  return match ? `sha256:${sha256(Buffer.from(match[1]!, "base64"))}` : `text:${sha256(entry)}`;
}

/** `gi-` and 32 hex digits of the hash of the intent. */
export function generationIntentKey(intent: Record<string, unknown>): string {
  return `gi-${sha256(canonicalJson({ v: 1, intent })).slice(0, 32)}`;
}

/** A fresh nonce for a request the caller explicitly wants as a new one. */
export function newRequestNonce(): string {
  return randomBytes(4).toString("hex");
}

/** The request id of an intent: the key itself, or the key with a nonce when a new request is asked for. */
export function directRequestId(intentKey: string, nonce?: string): string {
  return nonce ? `${intentKey}-n${nonce}` : intentKey;
}

/** True for an id made by `generationIntentKey`. Only these are locked as nodes of the sessionless "direct" scope. */
export function isGenerationIntentKey(id: string): boolean {
  return /^gi-[0-9a-f]{32}$/.test(id);
}
