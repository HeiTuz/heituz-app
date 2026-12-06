import { t } from "../i18n";

/** The dictionary key (under `mpw.errors`) of each error code the renderer may show. */
const MESSAGE_KEYS: Readonly<Record<string, string>> = {
  MPW_INPUT_TOO_LONG: "inputTooLong",
  MPW_INVALID_INPUT: "invalidInput",
  MPW_SOURCE_REQUIRED: "sourceRequired",
  MPW_INVALID_REFERENCE: "invalidReference",
  MPW_REFERENCE_UNSUPPORTED: "invalidReference",
  MPW_ASSET_UNAVAILABLE: "assetUnavailable",
  MPW_NEEDS_INPUT: "needsInput",
  MPW_DISCONNECTED: "disconnected",
  MPW_MODEL_REQUIRED: "modelRequired",
  MPW_INVALID_FINAL: "invalidFinal",
  MPW_UNUSABLE: "unusable",
  WORKFLOW_PROMPT_CYCLE: "workflowCycle",
  WORKFLOW_PROMPT_UNSUPPORTED: "workflowUnsupported",
  WORKFLOW_MPW_NEEDS_INPUT: "workflowNeedsInput",
};

// Never display arbitrary upstream messages or internal policy in the renderer.
export function mpwErrorMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const key = typeof code === "string" ? MESSAGE_KEYS[code] : undefined;
  return t(`mpw.errors.${key ?? "generic"}`);
}
