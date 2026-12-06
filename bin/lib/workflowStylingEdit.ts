import {
  STYLING_GROUP_FIELDS, STYLING_OPTIONS, STYLING_SLOTS, composeStylingPrompt, stylingChoicesOf, stylingOf, stylingProblems, stylingSlotsOf,
  type StylingGroup, type StylingProblemCode,
} from "../../shared/workflow/styling.js";

/**
 * `--edits` on a styling node (`kind:styling`): `set.slots` (slot name -> local photo paths, null or [] empties the slot) and
 * `set.styling` (option key such as "outer.fit" -> a value of the sentence table, "" = unspecified). Names and values come from
 * shared/workflow/styling.ts, so the answer to a wrong one lists the right ones. The node's prompt is never taken from the caller:
 * it is composed again from the edited data.
 */

export type StylingSlotsEdit = Record<string, string[] | null>;
export type StylingOptionsEdit = Record<string, string>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const OPTION_KEYS = Object.keys(STYLING_OPTIONS);
export const MAX_SLOT_PHOTOS = 6;

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseSlotsEdit(raw: unknown): Parsed<StylingSlotsEdit> {
  if (!isRecord(raw) || Object.keys(raw).length === 0) return { ok: false, message: `slots must be an object of slot name -> photo paths; slots: ${STYLING_SLOTS.join(", ")}` };
  const value: StylingSlotsEdit = {};
  for (const [slot, photos] of Object.entries(raw)) {
    if (!(STYLING_SLOTS as readonly string[]).includes(slot)) return { ok: false, message: `unknown slot "${slot}"; slots: ${STYLING_SLOTS.join(", ")}` };
    if (photos === null || (Array.isArray(photos) && photos.length === 0)) { value[slot] = null; continue; }
    const valid = Array.isArray(photos) && photos.length <= MAX_SLOT_PHOTOS && photos.every((photo) => typeof photo === "string" && photo !== "") && new Set(photos).size === photos.length;
    if (!valid) return { ok: false, message: `slot "${slot}" must be null, [] (empty the slot) or 1 to ${MAX_SLOT_PHOTOS} distinct, non-empty photo paths` };
    value[slot] = photos as string[];
  }
  return { ok: true, value };
}

export function parseOptionsEdit(raw: unknown): Parsed<StylingOptionsEdit> {
  if (!isRecord(raw) || Object.keys(raw).length === 0) return { ok: false, message: `styling must be an object of option key -> value; keys: ${OPTION_KEYS.join(", ")}` };
  const value: StylingOptionsEdit = {};
  for (const [key, choice] of Object.entries(raw)) {
    if (!OPTION_KEYS.includes(key)) return { ok: false, message: `unknown styling option "${key}"; keys: ${OPTION_KEYS.join(", ")}` };
    const allowed = stylingChoicesOf(key).map((entry) => entry.value);
    if (typeof choice !== "string" || (choice !== "" && !allowed.includes(choice))) {
      return { ok: false, message: `styling option "${key}" takes "" (unspecified) or one of: ${allowed.filter(Boolean).join(", ")}` };
    }
    value[key] = choice;
  }
  return { ok: true, value };
}

/** A photo not yet in the library stands in its slot under this name (a valid library path, so the node rules judge it) until the app's copy replaces it. */
export const pendingSlotPhoto = (path: string): string => `${encodeURIComponent(path)}.png`;

/** The node's data with the edit applied: options merged, slots set or emptied (new photos as pending names), the prompt composed again. */
export function applyStylingEdit(data: Record<string, unknown>, edit: { slots?: StylingSlotsEdit | undefined; styling?: StylingOptionsEdit | undefined }): Record<string, unknown> {
  const styling = stylingOf(data.styling) as unknown as Record<string, Record<string, string>> & Record<string, unknown>;
  for (const [key, value] of Object.entries(edit.styling ?? {})) {
    const [group = "", field = ""] = key.split(".");
    styling[group] = { ...styling[group], [field]: value };
  }
  const slots: Record<string, unknown> = { ...(isRecord(data.slots) ? data.slots : {}) };
  for (const [slot, photos] of Object.entries(edit.slots ?? {})) {
    if (photos === null) delete slots[slot];
    else slots[slot] = { referencePaths: photos.map(pendingSlotPhoto) };
  }
  return { ...data, styling, slots, prompt: composeStylingPrompt(styling, slots) };
}

/** The node's data with each pending photo name replaced by the library file the app made for it, the prompt composed again. */
export function settleSlotPhotos(data: Record<string, unknown>, stored: ReadonlyMap<string, string>): Record<string, unknown> {
  const slots = Object.fromEntries(Object.entries(isRecord(data.slots) ? data.slots : {}).map(([slot, entry]) => {
    const paths = isRecord(entry) && Array.isArray(entry.referencePaths) ? entry.referencePaths : null;
    return [slot, paths ? { referencePaths: paths.map((path) => stored.get(path as string) ?? path) } : entry];
  }));
  return { ...data, slots, prompt: composeStylingPrompt(data.styling, slots) };
}

const PROBLEM_TEXT: Readonly<Record<StylingProblemCode, string>> = {
  STYLING_SLOT_INVALID: "a slot holds something the engine cannot read as 1 to 6 library photos",
  STYLING_MODEL_REQUIRED: "the person (model) slot needs a photo",
  STYLING_GARMENT_REQUIRED: "at least one of the outer, top, bottom or dress slots needs a photo",
  STYLING_SLOT_CONFLICT: "a dress cannot be worn with a top or a bottom: empty the dress slot or both of the others",
  STYLING_DUPLICATE_REFERENCE: "the same photo is in more than one slot",
  STYLING_TOO_MANY_REFERENCES: "at most 10 photos in all (6 per slot)",
};

/** What the plan would refuse the edited node for, found before any photo is imported: null when it can run. */
export function stylingEditProblem(node: string, data: Record<string, unknown>): { code: StylingProblemCode; message: string; problems: StylingProblemCode[] } | null {
  const problems = stylingProblems(data.slots);
  const [code] = problems;
  return code ? { code, problems, message: `styling node "${node}": ${problems.map((problem) => PROBLEM_TEXT[problem]).join("; ")}` } : null;
}

/** What `workflow list` shows of a styling node: its filled slots, the options set, the slot names and every option with its values. */
export function stylingCurrent(data: Record<string, unknown>): Record<string, unknown> {
  const styling = stylingOf(data.styling) as unknown as Record<StylingGroup, Record<string, string>>;
  const slots = stylingSlotsOf(data.slots);
  return {
    prompt: typeof data.prompt === "string" ? data.prompt : "",
    slotNames: [...STYLING_SLOTS],
    slots: Object.fromEntries(STYLING_SLOTS.flatMap((slot) => slots[slot] ? [[slot, [...slots[slot]!]]] : [])),
    styling: Object.fromEntries((Object.keys(STYLING_GROUP_FIELDS) as StylingGroup[]).flatMap((group) =>
      STYLING_GROUP_FIELDS[group].flatMap((field) => styling[group][field] && OPTION_KEYS.includes(`${group}.${field}`) ? [[`${group}.${field}`, styling[group][field]]] : []))),
    options: Object.fromEntries(OPTION_KEYS.map((key) => [key, stylingChoicesOf(key).map((entry) => entry.value)])),
  };
}
