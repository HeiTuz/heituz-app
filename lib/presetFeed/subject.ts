/** Whose style a feed look is, counted from its published prompt. No node imports: the mobile app can take this file. */

const MALE = /\b(?:man|men|he|his|him|himself|male|boy|groom|husband|boyfriend)\b/gi;
const FEMALE = /\b(?:woman|women|she|her|hers|herself|female|girl|bride|wife|girlfriend)\b/gi;

/** 'group' is more than one person: it belongs to neither tab alone. */
export type PresetSubject = "f" | "m" | "group";

/** The side with more words wins, so a stray "a man" in a woman's scene or "his girlfriend" in a man's does not flip it. A tie is 'f'. */
export function subjectOfPreset(item: { readonly prompt: string; readonly people?: number | null }): PresetSubject {
  if (item.people != null && item.people !== 1) return "group";
  return (item.prompt.match(MALE)?.length ?? 0) > (item.prompt.match(FEMALE)?.length ?? 0) ? "m" : "f";
}
