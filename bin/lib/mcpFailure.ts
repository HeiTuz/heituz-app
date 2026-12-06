/**
 * What an agent may do after a failed tool call, read from the failure itself: the CLI's exit code (output.ts exitCodeForError),
 * its error code, and, for a run, the ledger's outcome and the reason code of the step that failed. The closed set:
 *   safe       nothing was sent, or the ledger shows the work definitely failed: calling again is fine.
 *   in-doubt   the request may have been sent and billed: look at run_status / jobs first; do not resend blindly.
 *   fix-input  the call itself is wrong (a refusal, a bad argument, a missing spendCap): change it before trying again.
 *   fix-setup  the app, a login or a lane is not ready: the user has to fix that first.
 */
export const RETRY_ADVICE = ["safe", "in-doubt", "fix-input", "fix-setup"] as const;
export type RetryAdvice = (typeof RETRY_ADVICE)[number];

export interface FailureContext { readonly exitCode?: number | undefined; readonly tool?: string | undefined }

const FIX_INPUT_CODES: ReadonlySet<string> = new Set([
  "SAFETY_REFUSAL", "MODERATION_REFUSED", "INVALID_ARGUMENT", "UNKNOWN_OPTION", "MCP_PARAMETER_INVALID", "NO_DEFAULT_MODEL",
  "CREDIT_SPEND_CAP_REQUIRED", "SPEND_CAP_INVALID", "SPEND_CAP_BELOW_PLAN", "SPEND_CAP_EXCEEDED",
]);
const FIX_SETUP_CODES: ReadonlySet<string> = new Set(["SERVER_UNREACHABLE", "LAN_TOKEN_REQUIRED", "OAUTH_UNAVAILABLE", "APIKEY_DISABLED"]);

/**
 * Tools whose failure without a ledger verdict may have had an effect: they send a request to a provider or the generation routes, or
 * write data (imports, saved graphs, a planned session). "safe" never promised "nothing was written", only that no billing was at risk,
 * so a write whose result is unknown is "in-doubt": check before resending or an import/session may be duplicated.
 */
const SENDING_TOOLS: ReadonlySet<string> = new Set([
  "heituz_generate", "heituz_edit", "heituz_video_generate", "heituz_workflow_run", "heituz_workflow_video",
  "heituz_vectorize", "heituz_video_analyze", "heituz_prompt_build",
  "heituz_workflow_plan", "heituz_graph_save", "heituz_history_import",
]);

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The step that explains a failed run: the first one that names a reason and neither got skipped nor succeeded (a success can carry a note code), else any step that does. */
export function stepCause(body: Record<string, unknown>): { code: string; reason: string | null } | null {
  const steps = Array.isArray(body.steps) ? body.steps.map(record) : [];
  const named = steps.filter((step) => word(step.reasonCode) !== null);
  const step = named.find((entry) => entry.state !== "skipped" && entry.state !== "succeeded") ?? named[0];
  return step ? { code: word(step.reasonCode)!, reason: word(step.reason) } : null;
}

export function retryAdvice(code: string, body: Record<string, unknown>, context: FailureContext = {}): RetryAdvice {
  const { exitCode, tool } = context;
  const outcome = word(body.outcome);
  if (code === "OUTCOME_UNKNOWN" || outcome === "in-doubt" || exitCode === 9) return "in-doubt";
  if (FIX_INPUT_CODES.has(code) || code.startsWith("PRODUCT_") || exitCode === 2 || exitCode === 5 || exitCode === 7) return "fix-input";
  if (FIX_SETUP_CODES.has(code) || code.startsWith("AUTH_") || exitCode === 3 || exitCode === 4) return "fix-setup";
  if (tool !== undefined && !SENDING_TOOLS.has(tool)) return "safe";
  return outcome === "failed" || outcome === "canceled" ? "safe" : "in-doubt";
}
