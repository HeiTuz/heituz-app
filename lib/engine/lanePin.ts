import type { RuntimeContext } from "../runtimeContext.js";
import { buildServerModelCapabilities } from "../modelCapabilities.js";
import { selectModelCapability, type ModelCapability, type PinnedLane } from "../../shared/index.js";

const cache = new Map<number, readonly ModelCapability[]>();

function capabilities(maxRefCount: number): readonly ModelCapability[] {
  let list = cache.get(maxRefCount);
  if (!list) {
    list = buildServerModelCapabilities(maxRefCount).capabilities;
    cache.set(maxRefCount, list);
  }
  return list;
}

/** The (lane, model, renderer) entry a request resolves to, or a lane-level entry when the model is not listed. */
export function resolveCapability(
  ctx: Pick<RuntimeContext, "config">, key: { provider: string; model: string; imageToolModel?: string | null | undefined },
): ModelCapability | undefined {
  const list = capabilities(ctx.config.limits.maxRefCount);
  const renderer = key.imageToolModel || undefined;
  return selectModelCapability(list, { lane: key.provider, model: key.model, renderer })
    ?? selectModelCapability(list, { lane: key.provider, model: key.model })
    ?? list.find((entry) => entry.lane === key.provider);
}

/**
 * Lane, model and renderer as the plan fixes them. A lane the capability list does not know
 * is pinned conservatively: development billing, no reconcile, no provider-side cancel.
 */
export function pinLane(
  ctx: Pick<RuntimeContext, "config">, key: { provider: string; model: string; imageToolModel?: string | null | undefined },
): PinnedLane {
  const entry = resolveCapability(ctx, key);
  return {
    provider: key.provider,
    model: key.model,
    renderer: entry?.renderer ?? null,
    billing: entry?.billing ?? "dev",
    supportsReconcile: entry?.supportsReconcile ?? false,
    supportsCancel: entry?.supportsCancel ?? false,
  };
}
