export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "none";

/**
 * The effort a lane runs with while the user has not picked one. The subscription planner only passes the prompt through to
 * the renderer, so it runs without reasoning; the paid API-key
 * lane was not measured and keeps the medium it always ran with.
 */
export function defaultReasoningEffortFor(provider: string | null | undefined): ReasoningEffort {
  return provider === "api" ? "medium" : DEFAULT_REASONING_EFFORT;
}

/**
 * The effort a request or a saved node carries: the user's pick, or nothing while they have not picked one, so the server applies
 * the default of the lane each step actually runs on and no copy of the panel's current default gets frozen anywhere.
 */
export function pickedReasoningEffort(s: { readonly reasoningEffort: ReasoningEffort; readonly reasoningEffortChosen: boolean }): ReasoningEffort | undefined {
  return s.reasoningEffortChosen ? s.reasoningEffort : undefined;
}

export const REASONING_EFFORT_STORAGE_KEY = "imggen2.reasoningEffort";

export const REASONING_EFFORT_OPTIONS: Array<{
  value: ReasoningEffort;
  shortLabel: string;
  fullLabelKey: string;
}> = [
  { value: "none", shortLabel: "off", fullLabelKey: "settings.reasoning.none" },
  { value: "low", shortLabel: "low", fullLabelKey: "settings.reasoning.low" },
  { value: "medium", shortLabel: "med", fullLabelKey: "settings.reasoning.medium" },
  { value: "high", shortLabel: "high", fullLabelKey: "settings.reasoning.high" },
  { value: "xhigh", shortLabel: "xhigh", fullLabelKey: "settings.reasoning.xhigh" },
  { value: "max", shortLabel: "max", fullLabelKey: "settings.reasoning.max" },
];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return REASONING_EFFORT_OPTIONS.some((option) => option.value === value);
}

// Compact single-char labels for the result metadata bar.
// NOTE: deliberately NOT REASONING_EFFORT_OPTIONS.shortLabel (off/low/med/high/xhigh) —
// those are multi-char dropdown labels and "med" collides with quality "m".
// The "R:" prefix disambiguates reasoning from quality (which already renders l/m/h).
const REASONING_SHORT: Record<Exclude<ReasoningEffort, "none">, string> = {
  low: "l",
  medium: "m",
  high: "h",
  xhigh: "x",
  max: "M",
};

export function formatReasoningLabel(
  effort: ReasoningEffort | undefined | null,
): string | null {
  // Guard with isReasoningEffort so a non-canonical persisted string can never
  // produce "R:undefined" (it just hides, like "none").
  if (!isReasoningEffort(effort) || effort === "none") return null;
  return `R:${REASONING_SHORT[effort]}`;
}
