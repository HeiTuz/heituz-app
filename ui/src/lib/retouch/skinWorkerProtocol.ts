import type { DetectionResult } from "./detectTypes";
import type { SkinBase } from "./skinPack";
import type { SkinScope } from "./skinRecipe";
import type { RgbaImage } from "./skinSpots";

// Messages between the page (skinWorkerClient) and the skin worker (skinWorkerHandler). The answer echoes the request id.

/** What buildSkinBase needs. The pixels are copied into the worker, so the caller keeps its own buffer. */
export interface SkinBaseRequest {
  detection: DetectionResult | null;
  raw: RgbaImage;
  selected: number;
  scope: SkinScope;
}

/** The worker returns the base without `raw`: the page already holds those pixels and puts them back. */
export type SkinBaseData = Omit<SkinBase, "raw">;

export type SkinWorkerRequest = { type: "build"; id: number } & SkinBaseRequest;

export type SkinWorkerResponse =
  | { type: "base"; id: number; base: SkinBaseData }
  | { type: "error"; id: number; message: string };
