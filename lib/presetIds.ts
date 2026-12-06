/**
 * The `presetIds` list a request or a stored record may carry, as an array of distinct strings. Older clients and saved data
 * still send it and it is written to metadata as received; nothing compiles it into a prompt any more.
 */
export function normalizePresetIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string"))];
}
