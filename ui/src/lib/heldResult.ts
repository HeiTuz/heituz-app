import { baseRequestId, type ClassicHold } from "./classicHold";
import type { TemplateHold } from "./templateHolds";
import type { GenerateItem } from "../types";

/**
 * A result whose request has an attempt in doubt (or one that replaced such an attempt and is not settled): running it again
 * from here would be a second request over a possibly billed one, so "edit and run again" is not offered. The attempts are
 * decided on the hold rows ("check again", "generate anew"), never from a result.
 */
export function isHeldResult(item: Pick<GenerateItem, "requestId">, classicHolds: readonly ClassicHold[], templateHolds: readonly TemplateHold[]): boolean {
  if (!item.requestId) return false;
  const id = baseRequestId(item.requestId);
  return classicHolds.some((hold) => baseRequestId(hold.requestId) === id) || templateHolds.some((entry) => baseRequestId(entry.hold.requestId) === id);
}
