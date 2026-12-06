import { jsonFetch } from "./api-core";
import type { ModelCapabilityList } from "../../../shared/capability/schema";

const SCHEMA_ID: ModelCapabilityList["schema"] = "imggen2.model-capabilities/1";

function isModelCapabilityList(value: unknown): value is ModelCapabilityList {
  const list = value as Partial<ModelCapabilityList> | null;
  return !!list && list.schema === SCHEMA_ID && Array.isArray(list.capabilities) && Array.isArray(list.runtimeLanes);
}

let cached: Promise<ModelCapabilityList> | null = null;

/** Per (lane, model, renderer) capabilities from the server. Fetched once per page load. */
export function getModelCapabilities(): Promise<ModelCapabilityList> {
  cached ??= jsonFetch<unknown>("/api/capabilities/models").then((body) => {
    if (!isModelCapabilityList(body)) throw new Error("MODEL_CAPABILITIES_INVALID");
    return body;
  }).catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
}
