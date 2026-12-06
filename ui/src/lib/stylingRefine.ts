import { jsonFetch } from "./api-core";
import type { MpwEngine } from "../../../lib/mpw/service";
import { REFINE_MAX_CHARS, checkRefined, stylingRefineInput, type RefineRejection, type RefineResult } from "../../../shared/workflow/stylingRefine";

export { REFINE_MAX_CHARS, checkRefined, stylingRefineInput };
export type { RefineRejection, RefineResult };

/** The target the refined sentence is for: the credit lane's Seedream, whose own MPW note keeps the rewrite short and faithful. */
const REFINE_TARGET = { provider: "fal", model: "seedream-5-5" } as const;

/** Whether the chosen MPW account can answer now; the same reading the MPW node uses. */
export const refineReady = (s: { engine: MpwEngine; models: Record<MpwEngine, string>; connected: Record<MpwEngine, boolean>; modelOptions: Record<MpwEngine, string[]> }): boolean =>
  s.connected[s.engine] && s.modelOptions[s.engine].includes(s.models[s.engine]);

/** One MPW call on the free sentence alone, no reference images. Transport and engine failures throw as `jsonFetch` does. */
export async function refineFreePrompt(free: string, selection: { engine: MpwEngine; model: string }, signal?: AbortSignal): Promise<RefineResult> {
  const response = await jsonFetch<{ finalPrompt?: unknown }>("/api/mpw/prepare", {
    method: "POST", headers: { "Content-Type": "application/json" }, ...(signal ? { signal } : {}),
    body: JSON.stringify({ input: stylingRefineInput(free), engine: selection.engine, model: selection.model, target: REFINE_TARGET }),
  });
  return checkRefined(free, typeof response.finalPrompt === "string" ? response.finalPrompt : "");
}
