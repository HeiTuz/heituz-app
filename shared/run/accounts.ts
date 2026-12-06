/** Transient admission state, kept outside the immutable plan and its hash. */
export interface RunAccountReadiness {
  readonly account: "chatgpt" | "grok";
  /** False only when login is required. Unknown readiness does not block a run. */
  readonly ready: boolean;
  readonly reason?: "login_required" | "unknown";
}
