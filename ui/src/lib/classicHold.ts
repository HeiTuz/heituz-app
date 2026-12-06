import type { ClassicHoldView } from "./api-runs";

/**
 * Requests of the classic screens (generate, multimode, edit) whose outcome is in doubt. The server's ledger is what
 * knows them (`GET /api/runs/holds`); this is the shape the screen keeps, plus the one thing the server does not: the
 * request itself, so that an explicit "generate anew" can send the same thing again. That is held in memory only, for the
 * window's life, and only for requests this window made; after a reload a notice offers "check again", and "generate anew"
 * starts when the same request is made again from the composer (the server then refuses it and names the attempts).
 */

export type ClassicHold = ClassicHoldView & {
  /** A look the user asked for is under way. Never saved. */
  checking?: boolean;
};

export type ClassicRequestKind = "generate" | "multimode";

export interface ClassicRequestMemory {
  readonly kind: ClassicRequestKind;
  readonly payload: Record<string, unknown>;
}

const MEMORY_LIMIT = 20;
const byRequest = new Map<string, ClassicRequestMemory>();
const byIntent = new Map<string, ClassicRequestMemory>();

function remember(map: Map<string, ClassicRequestMemory>, key: string, memory: ClassicRequestMemory): void {
  map.delete(key);
  map.set(key, memory);
  while (map.size > MEMORY_LIMIT) map.delete(map.keys().next().value as string);
}

/** Keeps what a request sent, by its request id, until the server says which intent it belongs to. */
export function rememberClassicRequest(requestId: string, memory: ClassicRequestMemory): void {
  remember(byRequest, requestId, memory);
}

/** The request id the server uses for a step of a request (`<id>.<n>` for the n-th image of a batch). */
export const baseRequestId = (requestId: string): string => requestId.replace(/\.\d+$/, "");

/** The server named the intent of a request (in an unknown outcome or a refusal): from now on that intent has a request to send again. */
export function bindClassicIntent(requestId: string, intentKey: string): void {
  const memory = byRequest.get(baseRequestId(requestId));
  if (memory) remember(byIntent, intentKey, memory);
}

export function classicRequestForIntent(intentKey: string): ClassicRequestMemory | null {
  return byIntent.get(intentKey) ?? null;
}

export function forgetClassicMemoryForTests(): void {
  byRequest.clear();
  byIntent.clear();
}

export const isCheckingHold = (hold: Pick<ClassicHold, "state">): boolean => hold.state !== "unknown";

/** The holds that belong to one intent: what a single "generate anew" has to name. */
export const holdsOfIntent = (holds: readonly ClassicHold[], intentKey: string): ClassicHold[] => holds.filter((hold) => hold.intentKey === intentKey);

/**
 * What a "generate anew" over an intent has to name: its holds, except those a later hold was already a "generate anew"
 * over (the chain's newest attempt covers them). Naming more than that would ask for, and pay for, more images.
 */
export function holdsToDecideOver(holds: readonly ClassicHold[], intentKey: string): ClassicHold[] {
  const ofIntent = holdsOfIntent(holds, intentKey);
  const covered = new Set(ofIntent.map((hold) => hold.supersedes).filter((id): id is string => typeof id === "string"));
  return ofIntent.filter((hold) => !covered.has(hold.attemptId));
}

/**
 * A hold whose "generate anew" is under way: a later hold names it as the attempt it replaces, and that later attempt is being
 * looked at (it was sent or accepted and has not ended). A replacement that is itself in doubt does not count: that is a hold
 * to decide over, and the decision names the newest attempt of the chain.
 */
export const anewRunningOf = (holds: readonly ClassicHold[], hold: ClassicHold): boolean =>
  holds.some((other) => other.supersedes === hold.attemptId && isCheckingHold(other));

/**
 * The request body of a "generate anew": the request as it was sent, under a new id, naming the attempts in doubt. A generate
 * asks for exactly as many images as it names attempts (each new image replaces one of them); a multimode request keeps its
 * own count.
 */
export function classicAnewPayload(
  kind: ClassicRequestKind, anew: { readonly payload: Record<string, unknown>; readonly supersedesAttemptIds: readonly string[] }, requestId: string,
): Record<string, unknown> {
  const body = { ...anew.payload, requestId, supersedesAttemptIds: anew.supersedesAttemptIds };
  return kind === "generate" ? { ...body, n: anew.supersedesAttemptIds.length } : body;
}

/** The failures after which the screen shows a notice instead of a plain error: the ledger says unknown, or it refused a repeat. */
export function isClassicDoubt(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: unknown; outcome?: unknown };
  return failure.outcome === "unknown" || failure.code === "RUN_STEP_UNCERTAIN" || failure.code === "CANCELED_AFTER_SUBMIT";
}

/** The intent key a failure names: in the error itself (an unknown outcome) or in the refusal's details. */
export function intentKeyOf(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const failure = error as { intentKey?: unknown; details?: unknown };
  if (typeof failure.intentKey === "string") return failure.intentKey;
  const details = failure.details;
  if (details && typeof details === "object" && typeof (details as { intentKey?: unknown }).intentKey === "string") return (details as { intentKey: string }).intentKey;
  return null;
}
