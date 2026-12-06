import { getCapabilities } from "../lib/api";
import { getModelCapabilities } from "../lib/api-model-capabilities";
import { DEFAULT_REFERENCE_IMAGE_LIMIT } from "./storeHelpers";
import { coerceNaiOverrides } from "../lib/naiOptions";
import type { StoreSet } from "./storeTypes";

export function normalizeReferenceLimit(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_REFERENCE_IMAGE_LIMIT;
  return Math.max(1, Math.trunc(numeric));
}

export async function syncCapabilitiesImpl(set: StoreSet): Promise<void> {
  // Asked at the same time as the lane-level answer below. A list that cannot be read leaves modelCapabilities null, so the
  // tray keeps the lane-level limit instead of guessing one.
  const models = getModelCapabilities().then((list) => list.capabilities, () => null);
  try {
    const capabilities = await getCapabilities();
    set({
      referenceLimit: normalizeReferenceLimit(capabilities.limits?.maxRefCount),
      imageLaneControls: capabilities.imageLane ?? { outputCompression: false, partialImages: 0, batchN: false },
      // Coerced like persisted overrides: a field this client version does not
      // understand contributes nothing rather than corrupting the resolve.
      naiServerDefaults: coerceNaiOverrides(capabilities.defaults?.nai ?? null),
    });
  } catch {
    set({ referenceLimit: DEFAULT_REFERENCE_IMAGE_LIMIT });
  }
  const list = await models;
  if (list) set({ modelCapabilities: list });
}
