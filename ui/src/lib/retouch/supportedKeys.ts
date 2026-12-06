/**
 * Which recipe keys the engine really draws. The retouch panel shows only these, so it never offers a slider that does nothing.
 * FACE_SPLIT_SUPPORTED_KEYS is the subset of paired keys whose right side the engine draws separately.
 */
import { PAIRED_FACE_KEYS } from "./faceKeys";
import { FACE_SUPPORTED_KEYS as ENGINE_FACE_KEYS } from "./face/registry";
import { SKIN_SUPPORTED_KEYS as ENGINE_SKIN_KEYS } from "./skinRecipe";

export const FACE_SUPPORTED_KEYS: ReadonlySet<string> = new Set([...ENGINE_FACE_KEYS, "faceHighlight"]);

export const SKIN_SUPPORTED_KEYS: ReadonlySet<string> = new Set(ENGINE_SKIN_KEYS);

export const FACE_SPLIT_SUPPORTED_KEYS: ReadonlySet<string> = new Set(
  [...PAIRED_FACE_KEYS].filter((key) => FACE_SUPPORTED_KEYS.has(key)),
);

