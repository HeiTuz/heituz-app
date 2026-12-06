import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Last-resort people count for a run whose package.json, state.concept, state.json and the id table
 * in feedMetadata all leave `people` empty (유신 2026-12-01: published runs must record framing and
 * people; null is not allowed).
 *
 * Two sources, and only these:
 *   - `concept.character`: a non-empty string is one named person → 1.
 *     `concept.characters` is a pool of available characters (four names on the 2026-10-11..13
 *     runs), not the number of people in the picture, and is not read.
 *   - `identity_spec.people`: an array of person objects. Length 1 → 1, length 2 → 2
 *     (`identity_build.validate` only allows those lengths). The spec is read from the run
 *     (`package.json`, `state.concept`, `state.json`, `src.json`, `source/src.json`).
 *
 * A count that is not 1 or 2, a shape that is not one of the two above, or a disagreement
 * between the two sources, is left empty. Nothing is guessed. A spec that is there but not
 * usable (0, 3 or more people, a string array, no `people` array) does not fall through to
 * `character`: the run has a record of its cast and it is unreadable, so the result is empty.
 * Only a missing spec (absent or `null`) leaves `character` as the only source.
 *
 * Contrast against live runs (threads-daily, read on 2026-12-04, 184 runs):
 *   - 8 runs record `concept.people === 1` and also have `concept.character` as a single
 *     non-empty string (hana, Juri, Chaewon, Xiǎo Lán). The two agree.
 *   - No run records `concept.people === 2`. The two id-table two-person runs
 *     (2026-11-26-lunch, 2026-11-28-lunch) have a single `concept.character` string and no
 *     identity_spec on the run (the couple spec for 2026-11-28-lunch lives on the pinterest
 *     source, not in the run folder). Character alone would say 1, which would be wrong; this
 *     fallback is not applied to them because the id table already has people 2.
 *   - The 12-02, 12-03 and 12-04 morning runs have `character` as a single string and
 *     `src.json` `identity_spec.people` of length 1; both say 1.
 */
export const PEOPLE_FROM_CAST = [1, 2] as const;
export type PeopleFromCast = (typeof PEOPLE_FROM_CAST)[number];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** 1 when `concept.character` is a single non-empty string; otherwise nothing. */
export function peopleCountFromCharacter(concept: unknown): PeopleFromCast | undefined {
  if (!isRecord(concept)) return undefined;
  const raw = concept.character;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  return 1;
}

/** 1 or 2 when `identity_spec.people` is an array of that many objects; otherwise nothing. */
export function peopleCountFromIdentitySpec(spec: unknown): PeopleFromCast | undefined {
  if (!isRecord(spec)) return undefined;
  const people = spec.people;
  if (!Array.isArray(people) || (people.length !== 1 && people.length !== 2)) return undefined;
  if (!people.every((entry) => isRecord(entry))) return undefined;
  return people.length as PeopleFromCast;
}

/**
 * The last-resort count. When both sources have a count and they differ, the result is empty.
 * A spec that is present but unusable gives nothing; only an absent (or `null`) spec lets `character` stand alone.
 */
export function peopleFromCast(concept: unknown, identitySpec: unknown): PeopleFromCast | undefined {
  const fromCharacter = peopleCountFromCharacter(concept);
  const fromSpec = peopleCountFromIdentitySpec(identitySpec);
  if (identitySpec !== undefined && identitySpec !== null && fromSpec === undefined) return undefined;
  if (fromCharacter !== undefined && fromSpec !== undefined && fromCharacter !== fromSpec) return undefined;
  return fromSpec ?? fromCharacter;
}

/** First identity_spec among the run's own JSON files that is not null (a `null` there means none, so src.json is still read), or `undefined`. */
export async function readRunIdentitySpec(dir: string, ...objects: readonly unknown[]): Promise<unknown> {
  for (const object of objects) {
    if (isRecord(object) && object.identity_spec != null) return object.identity_spec;
  }
  for (const relative of ["src.json", "source/src.json"]) {
    const raw = await readFile(join(dir, relative), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (raw === undefined) continue;
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && parsed.identity_spec != null) return parsed.identity_spec;
  }
  return undefined;
}
