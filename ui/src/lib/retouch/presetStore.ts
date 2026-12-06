/** The saved preset list: allowlist read, name rules, list edits and local persistence. */
import { sanitizePresetRecipe, type PresetRecipe } from "./presetRecipe";

export interface RetouchPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  recipe: PresetRecipe;
}

export const PRESET_STORAGE_KEY = "imggen2.photoEditPresets.v1";
export const MAX_PRESETS = 50;
export const MAX_PRESET_NAME = 60;

export function cleanPresetName(name: string): string | null {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, MAX_PRESET_NAME).trim();
  return clean === "" ? null : clean;
}

/** Reads a stored or imported list. Only id, name, timestamps and the sanitized recipe survive; everything else is dropped. */
export function readPresets(raw: unknown): RetouchPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RetouchPreset[] = [];
  for (const item of raw) {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const name = typeof entry.name === "string" ? cleanPresetName(entry.name) : null;
    if (typeof entry.id !== "string" || entry.id === "" || seen.has(entry.id) || !name) continue;
    seen.add(entry.id);
    const createdAt = typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt) ? entry.createdAt : 0;
    const updatedAt = typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : createdAt;
    out.push({ id: entry.id, name, createdAt, updatedAt, recipe: sanitizePresetRecipe(entry.recipe) });
    if (out.length >= MAX_PRESETS) break;
  }
  return out;
}

export function addPreset(list: RetouchPreset[], name: string, recipe: PresetRecipe, id: string, now: number): RetouchPreset[] {
  const clean = cleanPresetName(name);
  if (!clean || list.length >= MAX_PRESETS) return list;
  return [...list, { id, name: clean, createdAt: now, updatedAt: now, recipe: sanitizePresetRecipe(recipe) }];
}

export function renamePreset(list: RetouchPreset[], id: string, name: string, now: number): RetouchPreset[] {
  const clean = cleanPresetName(name);
  if (!clean) return list;
  return list.map((preset) => (preset.id === id ? { ...preset, name: clean, updatedAt: now } : preset));
}

export const removePreset = (list: RetouchPreset[], id: string): RetouchPreset[] => list.filter((preset) => preset.id !== id);

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "setItem">;

export function loadPresets(storage: ReadStorage | null = typeof localStorage === "undefined" ? null : localStorage): RetouchPreset[] {
  if (!storage) return [];
  try {
    return readPresets(JSON.parse(storage.getItem(PRESET_STORAGE_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** Writes the list. Returns false when storage is missing, full or blocked; the in-memory list is unchanged by this function. */
export function savePresets(list: RetouchPreset[], storage: WriteStorage | null = typeof localStorage === "undefined" ? null : localStorage): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PRESET_STORAGE_KEY, JSON.stringify(readPresets(list)));
    return true;
  } catch {
    return false;
  }
}
