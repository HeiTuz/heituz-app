import { create } from "zustand";
import { mpwErrorMessage } from "../lib/mpwErrorMessage";
import { t } from "../i18n";
import { jsonFetch } from "../lib/api-core";
import { hasSavedMpwChoice, readMpwPreferences, writeMpwPreferences, type MpwPreferences } from "../lib/mpwPreferences";
import { mpwRecommendation } from "../lib/mpwRecommendation";
import { saveGenerationDefaultsPatch } from "./storePersistence";
import type { MpwEngine } from "../../../lib/mpw/service";

type MpwState = MpwPreferences & {
  connected: Record<MpwEngine, boolean>;
  /** The server has answered for the accounts at least once, so `connected` is a reading and not the starting value. */
  statusKnown: boolean;
  /** The last account read failed, so `connected` (all false) is no reading. `error` cannot tell this: a setting or a failed run also fills it. */
  statusFailed: boolean;
  modelOptions: Record<MpwEngine, string[]>;
  phase: "idle" | "preparing" | "failed" | "canceled";
  error: string | null;
  cancel: (() => void) | null;
  configure: (patch: Partial<MpwPreferences>) => boolean;
  refresh: () => Promise<void>;
};
export const useMpwStore = create<MpwState>((set, get) => ({
  ...readMpwPreferences(), modelOptions: { codex: [], claude: [], grok: [] }, connected: { codex: false, claude: false, grok: false }, statusKnown: false, statusFailed: false, phase: "idle", error: null, cancel: null,
  configure(patch) {
    if (get().phase === "preparing") return false;
    const { enabled, engine, models } = { ...get(), ...patch };
    if (enabled && (!get().connected[engine] || !get().modelOptions[engine].includes(models[engine]))) {
      set({ error: t("mpw.errors.configure") });
      return false;
    }
    writeMpwPreferences({ enabled, engine, models });
    // Also scrub a draft persisted before switching ON, retaining UI memory.
    saveGenerationDefaultsPatch({});
    set({ enabled, engine, models, phase: "idle", error: null });
    return true;
  },
  async refresh() {
    try {
      const view = await jsonFetch<{ connected: Record<MpwEngine, boolean>; defaults?: Partial<Record<MpwEngine, string>>; models?: Partial<Record<MpwEngine, string[]>> }>("/api/mpw/status");
      const models = { ...get().models };
      for (const engine of ["codex", "claude", "grok"] as const) {
        if (!models[engine] && typeof view.defaults?.[engine] === "string") models[engine] = view.defaults[engine];
      }
      const modelOptions = { codex: view.models?.codex ?? (view.defaults?.codex ? [view.defaults.codex] : []), claude: view.models?.claude ?? (view.defaults?.claude ? [view.defaults.claude] : []), grok: view.models?.grok ?? (view.defaults?.grok ? [view.defaults.grok] : []) };
      const connected = { codex: view.connected?.codex === true, claude: view.connected?.claude === true, grok: view.connected?.grok === true };
      // Only a model the server actually offers is recommended; otherwise the server's own default stays.
      const candidate = hasSavedMpwChoice() ? null : mpwRecommendation(connected);
      const recommendation = candidate && modelOptions[candidate.engine].includes(candidate.model) ? candidate : null;
      if (recommendation) models[recommendation.engine] = recommendation.model;
      set({ engine: recommendation?.engine ?? get().engine, models, modelOptions, statusKnown: true, statusFailed: false, error: get().phase === "idle" ? null : get().error, connected });
    } catch (error) { set({ statusFailed: true, connected: { codex: false, claude: false, grok: false }, modelOptions: { codex: [], claude: [], grok: [] }, error: mpwErrorMessage(error) }); }
  },
}));
