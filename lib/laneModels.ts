// Normalized model catalog entry shapes served by /api/models lanes.
// Secret-free by construction; the UI mirrors these shapes in ui/src/lib/modelCatalog.ts.

export type LaneParameterValue = string | number | boolean;
export type LaneParameterType = "string" | "number" | "boolean" | "string_array";

export interface LaneModelParameter {
  name: string;
  type: LaneParameterType;
  required?: boolean | undefined;
  description?: string | undefined;
  default?: LaneParameterValue | undefined;
  options?: LaneParameterValue[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
}

export interface LaneModelCapabilities {
  source: "verified-contract";
  aspectRatios: string[];
  parameters: LaneModelParameter[];
  inputRoles: string[];
}

export interface LaneModelEntry {
  id: string;
  label: string;
  description?: string | undefined;
  /** false marks a catalog-only row the lane cannot run yet. */
  executable?: boolean | undefined;
  lockReason?: string | undefined;
  capabilities: LaneModelCapabilities;
}

export type LaneModels = { image: LaneModelEntry[]; video: LaneModelEntry[] };
