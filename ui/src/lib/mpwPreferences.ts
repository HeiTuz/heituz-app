import type { MpwEngine } from "../../../lib/mpw/service";
import { MPW_ENGINES_SHOWN } from "./mpwEngines";

export const MPW_SETTINGS_KEY = "imggen2.mpw.settings.v1";
const FINAL_KEY = "imggen2.mpw.final.v1";
const FINAL_CONTEXT_KEY = "imggen2.mpw.final-context.v1";
type FinalContext = { signature: string; input?: string };
// Original preparation input stays in memory; persisted context has no raw draft.
let lastFinal: { prompt: string; context: FinalContext } | undefined;
export type MpwPreferences = { enabled: boolean; engine: MpwEngine; models: Record<MpwEngine, string> };
export function hasSavedMpwChoice(): boolean {
  try {
    const value = JSON.parse(localStorage.getItem(MPW_SETTINGS_KEY) || "{}");
    return MPW_ENGINES_SHOWN.includes(value.engine);
  } catch { return false; }
}
export function readMpwPreferences(): MpwPreferences {
  const defaults: MpwPreferences = { enabled: false, engine: "codex", models: { codex: "", claude: "", grok: "" } };
  try {
    const value = JSON.parse(localStorage.getItem(MPW_SETTINGS_KEY) || "{}");
    // An engine the screens do not offer falls back to the default one.
    const engine: MpwEngine = MPW_ENGINES_SHOWN.includes(value.engine) ? value.engine : "codex";
    return { enabled: value.enabled === true, engine, models: {
      codex: typeof value.models?.codex === "string" ? value.models.codex.slice(0, 120) : "",
      claude: typeof value.models?.claude === "string" ? value.models.claude.slice(0, 120) : "",
      grok: typeof value.models?.grok === "string" ? value.models.grok.slice(0, 120) : "",
    } };
  } catch { return defaults; }
}
export function writeMpwPreferences(settings: MpwPreferences): void {
  localStorage.setItem(MPW_SETTINGS_KEY, JSON.stringify(settings));
}
export function rememberMpwFinal(prompt: string, context?: FinalContext): void {
  localStorage.setItem(FINAL_KEY, prompt);
  lastFinal = context ? { prompt, context } : undefined;
  if (context) localStorage.setItem(FINAL_CONTEXT_KEY, JSON.stringify({ prompt, signature: context.signature }));
  else localStorage.removeItem(FINAL_CONTEXT_KEY);
}
export function mpwFinalContext(prompt: string): FinalContext | undefined {
  if (lastFinal?.prompt === prompt) return lastFinal.context;
  try {
    const saved = JSON.parse(localStorage.getItem(FINAL_CONTEXT_KEY) || "null");
    if (saved?.prompt === prompt && typeof saved.signature === "string") return { signature: saved.signature };
  } catch { /* Missing/legacy context must not be invented. */ }
  return undefined;
}
export function isMpwFinal(prompt: string): boolean {
  try { return !!prompt && localStorage.getItem(FINAL_KEY) === prompt; } catch { return false; }
}
// Composer draft autosave must never preserve an unprocessed MPW input.
export function sanitizeMpwDraft<T extends { prompt?: string; insertedPrompts?: unknown }>(value: T): T {
  if (!readMpwPreferences().enabled) return value;
  const safe = { ...value, insertedPrompts: [] };
  if (!isMpwFinal(value.prompt || "")) delete safe.prompt;
  return safe;
}
