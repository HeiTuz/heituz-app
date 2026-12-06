import { buildSkinBase, type SkinBase } from "./skinPack";
import type { SkinBaseData, SkinWorkerRequest, SkinWorkerResponse } from "./skinWorkerProtocol";

export interface SkinWorkerDeps {
  post(response: SkinWorkerResponse, transfer: ArrayBuffer[]): void;
  /** Defaults to buildSkinBase; tests may hand in a stand-in. */
  build?: typeof buildSkinBase;
}

/** Every ArrayBuffer behind a typed array in plain data, once each: the list for postMessage's transfer. */
export function transferBuffers(value: unknown): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>();
  const seen = new Set<object>();
  const visit = (item: unknown): void => {
    if (!item || typeof item !== "object" || seen.has(item)) return;
    seen.add(item);
    if (ArrayBuffer.isView(item)) {
      if (item.buffer instanceof ArrayBuffer) found.add(item.buffer);
      return;
    }
    for (const child of Object.values(item)) visit(child);
  };
  visit(value);
  return [...found];
}

/** The worker side of the contract, free of browser globals so tests can drive it in memory. */
export function createSkinWorkerHandler(deps: SkinWorkerDeps): (request: SkinWorkerRequest) => void {
  const build = deps.build ?? buildSkinBase;
  return (request) => {
    try {
      const full: Partial<SkinBase> = { ...build(request.detection, request.raw, request.selected, request.scope) };
      delete full.raw;
      const base = full as SkinBaseData;
      deps.post({ type: "base", id: request.id, base }, transferBuffers(base));
    } catch (error) {
      deps.post({ type: "error", id: request.id, message: error instanceof Error ? error.message : String(error) }, []);
    }
  };
}
