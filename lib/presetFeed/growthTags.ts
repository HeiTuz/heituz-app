import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PresetFraming } from "../../shared/preset/feedTypes.js";

/**
 * The Threads automation's free tags (`tdh tag <run> --set key=value`, stored in `<source>/state/growth/tags.json` as
 * `{ "<run id>": { "<key>": "<value>" } }`). This is the last place `threadsRun.ts` looks for a run's framing, after the run's own
 * `post/package.json`, `state.concept` and `state.json` and the id table in `feedMetadata.ts`. Read only; nothing here writes.
 *
 * The tag vocabulary is the automation's own words, not the feed's, so it is mapped by this table and nothing else. A word that is
 * not in the table gives no framing (the preset stays untagged) instead of a guess.
 *
 * Why these words and not the others: of the runs that both carry a `framing` tag and are listed in `FRAMING_IDS`
 * (`feedMetadata.ts`, 2026-12-04, 82 tagged runs), these words agree with that table, and the ones left out do not:
 *   half-body      -> upper     24 of 26 listed runs (the other 2 are portrait)
 *   three-quarter  -> upper     12 of 12
 *   close-up       -> portrait   2 of 2 listed runs
 *   face-closeup   -> portrait   3 of 3
 *   정면 상반신     -> upper      1 of 1 (upper body)
 *   head-shoulder  split: 11 upper / 5 portrait   -> not mapped
 *   full-body      split:  4 full  / 3 upper      -> not mapped
 *   full-figure, "full figure"  1 full / 1 upper  -> not mapped
 *
 * People: the tag vocabulary has no key for how many people are in the picture (keys in use: framing, bet, photo_name, occasion,
 * cover, cover_basis, set_roles, palette, scene_time, scene_read, prop, expression). So no people is taken from the tags.
 */
export const GROWTH_TAG_FRAMING: Readonly<Record<string, PresetFraming>> = {
  "half-body": "upper",
  "three-quarter": "upper",
  "close-up": "portrait",
  "face-closeup": "portrait",
  "정면 상반신": "upper",
};

export type GrowthTags = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The feed framing for one tag word, or `undefined` when the table does not name it. Case and edge spaces do not matter. */
export function framingOfGrowthTag(value: unknown): PresetFraming | undefined {
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase();
  return Object.hasOwn(GROWTH_TAG_FRAMING, word) ? GROWTH_TAG_FRAMING[word] : undefined;
}

/** The framing the automation's tags give run `id`, or `undefined` when it has no `framing` tag or the word is not in the table. */
export function growthTagFraming(tags: GrowthTags | undefined, id: string): PresetFraming | undefined {
  const own = tags !== undefined && Object.hasOwn(tags, id) ? tags[id] : undefined;
  return own === undefined ? undefined : framingOfGrowthTag(own.framing);
}

/**
 * Reads `<sourceDir>/state/growth/tags.json`. No file means no tags; a file that is not a JSON object throws, so the export stops
 * instead of quietly publishing untagged presets.
 */
export async function readGrowthTags(sourceDir: string): Promise<GrowthTags> {
  const path = join(sourceDir, "state", "growth", "tags.json");
  const raw = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (raw === undefined) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`${path} is not an object`);
  const tags: Record<string, Record<string, unknown>> = {};
  for (const [run, entry] of Object.entries(parsed)) if (isRecord(entry)) tags[run] = entry;
  return tags;
}
