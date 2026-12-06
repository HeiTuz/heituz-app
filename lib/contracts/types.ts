// Contract catalog SoT types (WP2 / 020). Pure type module — no runtime imports.
// The catalog is the single source of truth for AI-facing tool contracts.

export type ContractNamespace = "imggen2";

export type JsonSchema = Record<string, unknown>;

export type TypedErrorCode =
  | "unknown_tool"
  | "invalid_input"
  | "upstream_error";

/** Built-in tools are always callable. */
export type AvailabilityState = "callable";

export interface Availability {
  state: AvailabilityState;
  /** Human/machine-readable judgment basis (e.g. "builtin"). */
  evidence?: string | undefined;
}

export interface ToolContract {
  /** Fully-qualified id: `imggen2.<name>`. */
  id: string;
  namespace: ContractNamespace;
  /** Canonical HeiTuz name. */
  name: string;
  title?: string | undefined;
  description: string;
  trust: "builtin";
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema | undefined;
  annotations?: Record<string, unknown> | undefined;
  errorContract: TypedErrorCode[];
  /** Interview Round 2: HeiTuz runtime owns all execution. */
  executionOwner: "imggen2-server";
  availability: Availability;
}
