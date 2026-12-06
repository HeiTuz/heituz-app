import type { BillingKind } from "../../../../shared/capability/schema";
import type { ImageAccountState } from "../../lib/accountStatus";

/**
 * What stands in the generate slot of the form (flow brief A.6, A.7; plan v2 M1): the generate button itself, or the one step that frees it.
 * Only a model that bills the user's own account waits on a connected account. A credit model never asks for one (decision 19): its press goes to the
 * plan confirmation. The slot never starts anything by itself: "connect" opens the account settings, "unreadable" reads the status again.
 */
export type GenerateEntry = "ready" | "connect" | "checking" | "unreadable";

export function generateEntryOf(billing: BillingKind | undefined, image: ImageAccountState): GenerateEntry {
  if (billing !== "subscription") return "ready";
  if (image === "notConnected") return "connect";
  if (image === "checking") return "checking";
  if (image === "unreadable") return "unreadable";
  return "ready";
}
