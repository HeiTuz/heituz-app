import { falSizeValue, isFalSize, parseFalSize } from "../../../lib/fal/size";
import { isKieSize } from "../../../lib/kie/options";
import type { Provider } from "../types";

/**
 * The lanes whose size is a ratio and a tier, written `<family>:<ratio>:<tier>` (`kie:16:9:2K`, `fal:3:2:1K`). The picker of such a
 * lane makes only its own family's values, and a value of another family means nothing to it, so a lane switch drops it.
 */
export type RatioTierFamily = "kie" | "fal";

const FAMILY_OF_LANE: Readonly<Partial<Record<Provider, RatioTierFamily>>> = { kie: "kie", fal: "fal" };

/** The family a size value belongs to, or null for a pixel size, `auto` and the other lanes' own forms. */
export function ratioTierFamilyOf(size: unknown): RatioTierFamily | null {
  if (isKieSize(size)) return "kie";
  if (isFalSize(size)) return "fal";
  return null;
}

/** The family this lane's picker makes, or null for a lane that takes pixel sizes. */
export const ratioTierFamilyOfLane = (provider: Provider): RatioTierFamily | null => FAMILY_OF_LANE[provider] ?? null;

/** A ratio-and-tier size that another lane's picker made: it is not this lane's value and has to go when the lane is picked. */
export function foreignRatioTierSize(provider: Provider, size: unknown): boolean {
  const family = ratioTierFamilyOf(size);
  return family !== null && family !== ratioTierFamilyOfLane(provider);
}

/** What the fal lane is asked for: its own size, a square pixel size as that ratio (the server reads them the same way), else 1:1 at 1K. */
export function resolveFalSize(size: unknown): string {
  const parsed = parseFalSize(size);
  return parsed ? falSizeValue(parsed.ratio, parsed.tier) : falSizeValue("1:1", "1K");
}
