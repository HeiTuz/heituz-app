export const CHARACTER_SHEET_FIELDS = ["height", "bodyType", "photoStyle", "hairColor", "upperBodyAngle", "emotion", "extra"] as const;
export type CharacterSheetField = typeof CHARACTER_SHEET_FIELDS[number];
export type CharacterSheet = Readonly<Record<CharacterSheetField, string>>;
export const CHARACTER_SHEET_FIELD_MAX = 1000;

export const CHARACTER_SHEET_DEFAULTS: CharacterSheet = {
  height: "", bodyType: "", photoStyle: "realistic photo", hairColor: "", upperBodyAngle: "front", emotion: "neutral", extra: "",
};

export function characterSheetIsEmpty(sheet: CharacterSheet): boolean {
  return CHARACTER_SHEET_FIELDS.every(key => !sheet[key].trim() || sheet[key] === CHARACTER_SHEET_DEFAULTS[key]);
}

/** File-boundary allowlist: keep only bounded strings; absent or invalid fields become blank. */
export function characterSheetOf(value: unknown): CharacterSheet | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const field = (key: CharacterSheetField): string => {
    const text = Reflect.get(value, key);
    return typeof text === "string" && Array.from(text).length <= CHARACTER_SHEET_FIELD_MAX ? text : "";
  };
  return {
    height: field("height"), bodyType: field("bodyType"), photoStyle: field("photoStyle"), hairColor: field("hairColor"),
    upperBodyAngle: field("upperBodyAngle"), emotion: field("emotion"), extra: field("extra"),
  };
}
