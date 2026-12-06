import { useCallback, useEffect, useState } from "react";
import {
  applyPreset, extractPreset, isPresetNeutral, presetUndoAllowed, restorePresetUndo, type PresetUndo,
} from "../../../lib/retouch/presetRecipe";
import {
  addPreset, loadPresets, MAX_PRESETS, removePreset, renamePreset, savePresets, type RetouchPreset,
} from "../../../lib/retouch/presetStore";
import type { RetouchController } from "./useCanvasRetouch";

export type PresetNotice = null | "save-failed";

export interface PresetController {
  presets: RetouchPreset[];
  canSave: boolean;
  canUndo: boolean;
  atLimit: boolean;
  notice: PresetNotice;
  save: (name: string) => boolean;
  apply: (id: string) => void;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  undo: () => void;
}

/** Preset list in local storage. One apply can be undone until the photo is reset, replaced or baked. */
export function usePhotoPresets(retouch: Pick<RetouchController, "recipe" | "setRecipe" | "applying" | "imageKey">): PresetController {
  const { recipe, setRecipe, applying, imageKey } = retouch;
  const [presets, setPresets] = useState<RetouchPreset[]>(loadPresets);
  const [mark, setMark] = useState<PresetUndo | null>(null);
  const [notice, setNotice] = useState<PresetNotice>(null);
  useEffect(() => {
    if (mark && !presetUndoAllowed(recipe, mark, imageKey, applying)) setMark(null);
  }, [applying, imageKey, mark, recipe]);
  const persist = useCallback((next: RetouchPreset[]) => {
    if (!savePresets(next)) {
      setNotice("save-failed");
      return false;
    }
    setNotice(null);
    setPresets(next);
    return true;
  }, []);
  const save = useCallback((name: string) => {
    if (presets.length >= MAX_PRESETS) return false;
    const next = addPreset(presets, name, extractPreset(recipe), crypto.randomUUID(), Date.now());
    return next === presets ? false : persist(next);
  }, [persist, presets, recipe]);
  const apply = useCallback((id: string) => {
    const preset = presets.find((item) => item.id === id);
    if (!preset) return;
    setMark({ before: extractPreset(recipe), after: preset.recipe, imageKey });
    setRecipe((current) => applyPreset(current, preset.recipe));
  }, [imageKey, presets, recipe, setRecipe]);
  const undo = useCallback(() => {
    if (!mark || applying) return;
    const snapshot = mark;
    setMark(null);
    setRecipe((current) => restorePresetUndo(current, snapshot, imageKey) ?? current);
  }, [applying, imageKey, mark, setRecipe]);
  return {
    presets, canSave: !isPresetNeutral(extractPreset(recipe)), canUndo: presetUndoAllowed(recipe, mark, imageKey, applying),
    atLimit: presets.length >= MAX_PRESETS, notice, save, apply, undo,
    rename: (id, name) => { persist(renamePreset(presets, id, name, Date.now())); },
    remove: (id) => { persist(removePreset(presets, id)); },
  };
}
