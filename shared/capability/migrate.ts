/**
 * Carrying a node's option values across an explicit model change (decisions D5). The caller decides when this runs: the node's model pick, never graph restore or render, which keep the stored
 * values as they are (G17) and let the input check and the estimate speak.
 *
 * Every rule here is deterministic — the same (from, to, values) gives the same (values, changes) — so the migration can be
 * shown, logged and undone. Pure: no zod, no node module, only a type of this directory, so the renderer can bundle it
 * (tests/shared-boundary.test.ts).
 */

import type { OptionControls } from "./controlTypes.js";

/** The stored values a model change may move. A key that is undefined is not the caller's business here. */
export interface MigratableValues {
  quality?: string | undefined;
  format?: string | undefined;
  size?: string | undefined;
}

/** One value that moved, for the one-line notice and the undo history. */
export interface MigrationChange {
  field: "quality" | "format" | "ratio" | "tier";
  from: string;
  /** null: the new model does not take this value at all, so it was dropped. */
  to: string | null;
}

/** Low to high, the one order every quality list is read on. A value outside it (e.g. `auto`) has no rank. */
const QUALITY_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;

const FORMAT_FALLBACK = "png";
const RATIO_FALLBACK = "1:1";
const RATIO_NUMERIC = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/;

function qualityRank(value: string): number {
  return (QUALITY_ORDER as readonly string[]).indexOf(value);
}

/** The lowest quality in the list, by rank; the first entry when no entry has a rank at all. */
function lowestQuality(list: readonly string[]): string {
  let best: string | null = null;
  let bestRank = Infinity;
  for (const entry of list) {
    const rank = qualityRank(entry);
    if (rank >= 0 && rank < bestRank) {
      best = entry;
      bestRank = rank;
    }
  }
  return best ?? list[0]!;
}

/** The quality to keep: the value itself, the highest one at or below it, or — with nothing below — the list's lowest. */
function pickQuality(list: readonly string[], value: string): string | null {
  if (list.length === 0) return null;
  if (list.includes(value)) return value;
  const rank = qualityRank(value);
  // A value the order does not know (e.g. `auto`) cannot be lowered, so it settles on medium where there is one.
  if (rank < 0) return list.includes("medium") ? "medium" : list[0]!;
  let best: string | null = null;
  let bestRank = -1;
  for (const entry of list) {
    const entryRank = qualityRank(entry);
    if (entryRank >= 0 && entryRank <= rank && entryRank > bestRank) {
      best = entry;
      bestRank = entryRank;
    }
  }
  return best ?? lowestQuality(list);
}

/** The format to keep: the value itself, png where the list has it, otherwise the list's first entry. */
function pickFormat(list: readonly string[], value: string): string | null {
  if (list.length === 0) return null;
  if (list.includes(value)) return value;
  return list.includes(FORMAT_FALLBACK) ? FORMAT_FALLBACK : list[0]!;
}

/** The ratio as a number, or null when it is not a `w:h` pair (`auto`, a word). */
function ratioNumber(ratio: string): number | null {
  const match = RATIO_NUMERIC.exec(ratio);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return Number.isFinite(width) && Number.isFinite(height) && height > 0 && width > 0 ? width / height : null;
}

/**
 * The ratio to keep: the value itself, else the numerically closest one. Distance is the log of the ratio of the two aspects, so
 * 5:4 sits as close to 4:3 as 4:3 sits to 5:4; a tie goes to the entry the new list names first. A non-numeric value (`auto`) that
 * the list does not take falls back to 1:1 or, without one, the first entry. Non-numeric entries are no candidate for a numeric
 * value.
 */
function pickRatio(list: readonly string[], value: string): string | null {
  if (list.length === 0) return null;
  if (list.includes(value)) return value;
  const target = ratioNumber(value);
  if (target === null) return list.includes(RATIO_FALLBACK) ? RATIO_FALLBACK : list[0]!;
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const entry of list) {
    const aspect = ratioNumber(entry);
    if (aspect === null) continue;
    const distance = Math.abs(Math.log(target / aspect));
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best ?? list[0]!;
}

/** A tier's size as a number (`1.5k` is 1.5). */
function tierNumber(tier: string): number {
  return Number(tier.slice(0, -1));
}

/** The tier to keep: the list's spelling of the same size, the highest size at or below the value, or the list's smallest. */
function pickTier(list: readonly string[], value: string): string | null {
  if (list.length === 0) return null;
  const target = tierNumber(value);
  let best: string | null = null;
  let bestSize = -Infinity;
  let lowest: string | null = null;
  let lowestSize = Infinity;
  for (const entry of list) {
    const size = tierNumber(entry);
    if (size === target) return entry;
    if (size <= target && size > bestSize) {
      best = entry;
      bestSize = size;
    }
    if (size < lowestSize) {
      lowest = entry;
      lowestSize = size;
    }
  }
  return best ?? lowest ?? list[0]!;
}

/** A size value taken apart: `prefix:ratio:tier[:suffix]`. The ratio may itself hold colons (`16:9`, `19.5:9`). */
interface SizeParts {
  prefix: string;
  ratio: string;
  tier: string;
  suffix: string | null;
}

const SIZE_PREFIX = /^[a-z-]+$/;
const SIZE_TIER = /^\d+(?:\.\d+)?[kK]$/;
const SIZE_RATIO = /^(?:auto|\d+(?:\.\d+)?:\d+(?:\.\d+)?)$/;

/**
 * Reads a size, or null when it is not of the shape above (a pixel size like `1024x1024`, a word, an unknown prefix). The tier
 * is read from the back: a trailing tier token ends the value, otherwise the token before the last one is the tier and the last
 * is the suffix (KIE's background).
 */
function parseSize(value: string): SizeParts | null {
  const tokens = value.split(":");
  const prefix = tokens[0];
  if (tokens.length < 3 || prefix === undefined || !SIZE_PREFIX.test(prefix)) return null;
  const last = tokens[tokens.length - 1]!;
  const beforeLast = tokens[tokens.length - 2];
  const trailingTier = SIZE_TIER.test(last);
  if (!trailingTier && (beforeLast === undefined || !SIZE_TIER.test(beforeLast))) return null;
  const tier = trailingTier ? last : beforeLast!;
  const ratioTokens = tokens.slice(1, trailingTier ? -1 : -2);
  const ratio = ratioTokens.join(":");
  if (ratioTokens.length === 0 || !SIZE_RATIO.test(ratio)) return null;
  return { prefix, ratio, tier, suffix: trailingTier ? null : last };
}

/** The size after the migration, reassembled in the same shape with the prefix and suffix kept. */
function migrateSize(size: string, to: OptionControls, changes: MigrationChange[]): string {
  const parts = parseSize(size);
  if (!parts || (to.ratios === null && to.tiers === null)) return size;
  const ratio = to.ratios === null ? parts.ratio : pickRatio(to.ratios, parts.ratio) ?? parts.ratio;
  const tier = to.tiers === null ? parts.tier : pickTier(to.tiers, parts.tier) ?? parts.tier;
  if (ratio !== parts.ratio) changes.push({ field: "ratio", from: parts.ratio, to: ratio });
  // A spelling change alone (2K -> 2k, the new list's way of writing the same size) is not a move, so it is not reported.
  if (tierNumber(tier) !== tierNumber(parts.tier)) changes.push({ field: "tier", from: parts.tier, to: tier });
  const suffix = parts.suffix === null ? "" : `:${parts.suffix}`;
  return `${parts.prefix}:${ratio}:${tier}${suffix}`;
}

/** Moves one listed value (quality, format): a list the new spec does not have drops it, otherwise the pick decides. */
function migrateListedValue(
  out: MigratableValues,
  changes: MigrationChange[],
  field: "quality" | "format",
  value: string,
  list: readonly string[] | null,
  pick: (list: readonly string[], value: string) => string | null,
): void {
  const picked = list === null ? null : pick(list, value);
  if (picked === null) {
    changes.push({ field, from: value, to: null });
    if (field === "quality") delete out.quality;
    else delete out.format;
    return;
  }
  if (picked === value) return;
  if (field === "quality") out.quality = picked;
  else out.format = picked;
  changes.push({ field, from: value, to: picked });
}

/**
 * The values a model change keeps, with the moves taken. A spec that is unknown on either side (null) leaves the values alone:
 * the caller has nothing to judge them against. The input objects are not touched; absent keys stay absent.
 */
export function migrateOptionValues(
  from: OptionControls | null,
  to: OptionControls | null,
  values: MigratableValues,
): { values: MigratableValues; changes: MigrationChange[] } {
  if (!from || !to) return { values: { ...values }, changes: [] };
  const out: MigratableValues = { ...values };
  const changes: MigrationChange[] = [];
  if (values.quality !== undefined) migrateListedValue(out, changes, "quality", values.quality, to.qualities, pickQuality);
  if (values.format !== undefined) migrateListedValue(out, changes, "format", values.format, to.formats, pickFormat);
  if (values.size !== undefined) {
    const size = migrateSize(values.size, to, changes);
    if (size !== values.size) out.size = size;
  }
  return { values: out, changes };
}
