import { effectiveImageControls } from "../modelControls.js";
import { MpwError } from "./service.js";
import { parseMpwTargetIds, parseMpwVariation, resolveMpwTarget, type MpwTarget, type MpwVariation } from "./target.js";

export function mpwTargetFor(provider: string, model: string): MpwTarget | undefined {
  return resolveMpwTarget(provider, model, effectiveImageControls(provider, model)?.promptMaxChars ?? null);
}

export function parseMpwRequestOptions(body: { target?: unknown; variation?: unknown }): { target?: MpwTarget; variation?: MpwVariation } {
  try {
    const ids = parseMpwTargetIds(body.target);
    const target = ids ? mpwTargetFor(ids.provider, ids.model) : undefined;
    const variation = parseMpwVariation(body.variation);
    return { ...(target ? { target } : {}), ...(variation ? { variation } : {}) };
  } catch (error) {
    throw new MpwError("MPW_INVALID_TARGET", (error as Error).message);
  }
}
