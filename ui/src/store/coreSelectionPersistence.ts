import {
  filterCoreSelectionMemory, reconcileCoreSelection,
  type CoreSelectionMemory, type CoreSelectionState,
} from "../lib/coreSelection";
import {
  loadGenerationDefaults, loadVideoDefaults, saveGenerationDefaultsPatch,
  saveImageModel, saveVideoDefaults,
} from "./storePersistence";
import { DEFAULT_IMAGE_MODEL } from "../lib/imageModels";
import {
  CORE_SELECTION_MEMORY_STORAGE_KEY, IMAGE_MODEL_STORAGE_KEY, OAUTH_DEFAULT_MODEL_MIGRATED_KEY,
} from "./persistenceRegistry";

function readMemoryEnvelope(): Record<string, unknown> | null {
  const raw = localStorage.getItem(CORE_SELECTION_MEMORY_STORAGE_KEY);
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function loadCoreSelectionMemory(): CoreSelectionMemory {
  try {
    const envelope = readMemoryEnvelope();
    return envelope?.version === 1 ? filterCoreSelectionMemory(envelope.lanes) : {};
  } catch {
    return {};
  }
}

export function saveCoreSelectionMemory(memory: CoreSelectionMemory): void {
  try {
    let envelope: Record<string, unknown> | null = null;
    try { envelope = readMemoryEnvelope(); } catch { /* Malformed v1 data can be replaced on an explicit action. */ }
    if (envelope && envelope.version !== undefined && envelope.version !== 1) return;
    const previous = envelope?.version === 1 ? filterCoreSelectionMemory(envelope.lanes) : {};
    // Replace supplied lane records, not individual slots: explicit clears stay cleared.
    const lanes = { ...previous, ...filterCoreSelectionMemory(memory) };
    localStorage.setItem(CORE_SELECTION_MEMORY_STORAGE_KEY, JSON.stringify({ version: 1, lanes }));
  } catch { /* Preference writes are best-effort; never clear unrelated keys. */ }
}

/**
 * Once per device (the marker is written by this move or by the first model save, never by a bare launch): 88894fa5 moved the subscription lane's default from GPT-6.1 Terra to the current default, but the app restores
 * the last model it saved, and Terra stayed a valid pick, so saved profiles kept the old default. A saved Terra cannot be told
 * from a deliberate one, so it moves once; a Terra picked after the marker is written is kept. Only the subscription lane's
 * saved pick (the panel's model while that lane is current, and the lane's remembered model) is touched.
 */
export function migrateSavedOauthDefaultModel(): void {
  const OLD_DEFAULT = "gpt-6.1-terra";
  try {
    if (localStorage.getItem(OAUTH_DEFAULT_MODEL_MIGRATED_KEY) !== null) return;
    if (loadCoreSelectionSnapshot().provider === "oauth" && localStorage.getItem(IMAGE_MODEL_STORAGE_KEY) === OLD_DEFAULT) {
      saveImageModel(DEFAULT_IMAGE_MODEL);
    }
    const remembered = loadCoreSelectionMemory().oauth;
    if (remembered?.image === OLD_DEFAULT) {
      saveCoreSelectionMemory({ oauth: { ...remembered, image: DEFAULT_IMAGE_MODEL } });
      localStorage.setItem(OAUTH_DEFAULT_MODEL_MIGRATED_KEY, "1");
    }
  } catch { /* best-effort: storage may be unavailable; the saved values then stay as they are */ }
}

export function loadCoreSelectionSnapshot(): CoreSelectionState {
  const generation = loadGenerationDefaults();
  const video = loadVideoDefaults();
  let imageModel: string | null = null;
  try { imageModel = localStorage.getItem(IMAGE_MODEL_STORAGE_KEY); } catch { /* Safe default below. */ }
  return reconcileCoreSelection({
    provider: generation.provider, imageModel, videoModelSelected: video.model,
    comfyWorkflow: generation.comfyWorkflow, comfyVideoWorkflow: generation.comfyVideoWorkflow,
  });
}

export function persistCoreSelection(selection: CoreSelectionState): void {
  saveImageModel(selection.imageModel);
  saveVideoDefaults({ model: selection.videoModelSelected });
  saveGenerationDefaultsPatch({
    provider: selection.provider, comfyWorkflow: selection.comfyWorkflow,
    comfyVideoWorkflow: selection.comfyVideoWorkflow,
  });
}
