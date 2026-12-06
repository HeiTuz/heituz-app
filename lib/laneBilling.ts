import type { BillingKind } from "../shared/capability/schema.js";
import type { CoreProviderId } from "./providers/registry.js";

/**
 * Who pays for each lane, kept apart from lib/modelCapabilities.ts (which builds the capability list and pulls in much of the server)
 * so the CLI can read it. The oauth and grok lanes run on the user's own subscription, kie and fal bill
 * credits, and every other lane is a development path that the product build leaves out. `LANE_FACTS` in modelCapabilities.ts reads these.
 */
export const LANE_BILLING: Readonly<Record<CoreProviderId, BillingKind>> = {
  oauth: "subscription",
  api: "dev",
  grok: "subscription",
  "grok-api": "dev",
  agy: "dev",
  "gemini-api": "dev",
  atlascloud: "dev",
  minimax: "dev",
  nai: "dev",
  comfy: "dev",
  kie: "credits",
  fal: "credits",
};

/** A lane's billing, or null for a lane that is not registered. */
export function laneBilling(lane: string): BillingKind | null {
  return Object.hasOwn(LANE_BILLING, lane) ? LANE_BILLING[lane as CoreProviderId] : null;
}

/** Lane id to billing for every registered lane: what an agent reads to tell subscription lanes from credit lanes. */
export function laneBillingTable(): Record<string, BillingKind> {
  return { ...LANE_BILLING };
}
