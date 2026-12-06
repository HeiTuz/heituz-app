/**
 * Decision 21: a policy refusal of a request that was billed in credits carries one line for every such model alike (refused
 * requests can use up credits without an image). The code that knows what the request was billed as marks the error, and the
 * surfaces that show a refusal (the error card, the node card) read the mark. Nothing here looks at a model.
 */

/** The codes a refusal by the provider's policy arrives with. */
export function isPolicyRefusal(code: unknown): boolean {
  return code === "MODERATION_REFUSED" || code === "SAFETY_REFUSAL";
}

/** The error, marked when the request it ended was billed in credits. Anything else (or an error that is not an object) passes through. */
export function markCreditsBilled<E>(error: E, billing: string | null | undefined): E {
  if (billing !== "credits" || typeof error !== "object" || error === null) return error;
  return Object.assign(error, { billing: "credits" as const });
}

/** Whether this error is a policy refusal of a request billed in credits: the one-line notice goes with it. */
export function needsPolicyNotice(code: unknown, error: unknown): boolean {
  return isPolicyRefusal(code) && (error as { billing?: unknown } | null)?.billing === "credits";
}
