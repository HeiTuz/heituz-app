import { ratioTierFamilyOf } from "../lib/ratioTierSize";
import { isImageToolModel, normalizeImageQuality } from "../lib/imageModels";
import type { CanvasExportBackground, HexColor } from "../types/canvas";
import { isCoreProviderId } from "../generated/providers";
import type {
  Count,
  ComposerInsertedPromptSnapshot,
  Format,
  HistoryStripLayout,
  ImageModel,
  Moderation,
  Provider,
  Quality,
  SizePreset,
  UIMode,
  LibraryTab,
} from "../types";
import {
  normalizeVideoModelValue,
} from "../lib/imageModels";
import {
  defaultReasoningEffortFor,
  isReasoningEffort,
  type ReasoningEffort,
} from "../lib/reasoning";
import { DEFAULT_WEB_SEARCH_ENABLED } from "../lib/webSearch";
import { ENABLE_AGENT_MODE, ENABLE_NODE_MODE } from "../lib/devMode";
import { normalizeGenerationCount } from "../lib/generationLimits";
import { parseRequestedCustomSide } from "../lib/size";
import { coerceNaiOverrides, type NaiOptionOverrides } from "../lib/naiOptions";
import {
  ACTIVE_SESSION_ID_STORAGE_KEY,
  CANVAS_EXPORT_BG_KEY,
  GENERATION_DEFAULTS_STORAGE_KEY,
  HISTORY_STRIP_LAYOUT_STORAGE_KEY,
  IMAGE_MODEL_STORAGE_KEY,
  REASONING_EFFORT_STORAGE_KEY,
  REASONING_LANE_DEFAULTS_MIGRATED_KEY,
  OAUTH_DEFAULT_MODEL_MIGRATED_KEY,
  NAI_OPTIONS_STORAGE_KEY,
  RIGHT_PANEL_OPEN_STORAGE_KEY,
  SELECTED_FILENAME_STORAGE_KEY,
  LIBRARY_TAB_STORAGE_KEY,
  LIBRARY_VIEW_STORAGE_KEY,
  UI_MODE_STORAGE_KEY,
  VIDEO_DEFAULTS_STORAGE_KEY,
  WEB_SEARCH_STORAGE_KEY,
} from "./persistenceRegistry";
import type { GalleryScope, InsertedPrompt } from "./storeTypes";

export type { InsertedPrompt } from "./storeTypes";

export { composePrompt } from "../lib/promptInput";

export function normalizeInsertedPrompt(value: unknown): InsertedPrompt | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    typeof item.name !== "string" ||
    typeof item.text !== "string"
  ) {
    return null;
  }
  return {
    id: item.id,
    name: item.name,
    text: item.text,
    placement: item.placement === "after" ? "after" : "before",
  };
}

export function normalizeInsertedPromptArray(value: unknown): InsertedPrompt[] | null {
  if (!Array.isArray(value)) return null;
  const prompts = value.map(normalizeInsertedPrompt);
  return prompts.every((item): item is InsertedPrompt => item !== null) ? prompts : null;
}

export function cloneInsertedPrompts(
  prompts: InsertedPrompt[],
): ComposerInsertedPromptSnapshot[] {
  return prompts.map((prompt) => ({
    id: prompt.id,
    name: prompt.name,
    text: prompt.text,
    placement: prompt.placement === "after" ? "after" : "before",
  }));
}

export function getHistoryComposerPatch(
  item: { composerPrompt?: string | null; composerInsertedPrompts?: unknown },
): { prompt?: string; insertedPrompts?: InsertedPrompt[] } {
  const restoredInsertedPrompts = normalizeInsertedPromptArray(item.composerInsertedPrompts);
  if (typeof item.composerPrompt === "string") {
    return {
      prompt: item.composerPrompt,
      insertedPrompts: restoredInsertedPrompts ?? [],
    };
  }
  if (restoredInsertedPrompts) return { insertedPrompts: restoredInsertedPrompts };
  return {};
}

export function loadRightPanelOpen(): boolean {
  try {
    const raw = localStorage.getItem(RIGHT_PANEL_OPEN_STORAGE_KEY);
    if (raw === null) return true;
    return JSON.parse(raw) === true;
  } catch {
    return true;
  }
}

/** The same width the phone layout uses (`useIsMobile`); false where there is no window to measure. */
function isPhoneViewport(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 800px)").matches;
}

export function loadUIMode(): UIMode {
  try {
    const raw = localStorage.getItem(UI_MODE_STORAGE_KEY);
    if (raw === "agent") return ENABLE_AGENT_MODE ? raw : "classic";
    if (raw === "node") return ENABLE_NODE_MODE ? raw : "classic";
    if (raw === "library") return localStorage.getItem(LIBRARY_TAB_STORAGE_KEY) === "assets" ? "home" : raw;
    if (raw === "assets") return "home";
    if (raw === "asset-gen") return raw;
    if (raw === "photo-edit") return raw;
    if (raw === "home") return raw;
    if (raw === "styles") return raw;
    if (raw === "classic") return raw;
    // A stored mode that is switched off in this build, or one this app does not know, falls back to the create screen.
    if (raw !== null) return "classic";
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  // Nothing stored: a first run opens on the home screen, or on a phone on the styles screen (photo, style, one button).
  return isPhoneViewport() ? "styles" : "home";
}

export function loadLibraryTab(): LibraryTab {
  try {
    const raw = localStorage.getItem(LIBRARY_TAB_STORAGE_KEY);
    if (raw === "results" || raw === "trash") return raw;
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  return "results";
}

/** The library opens on the grid every time; builds before that remembered the view, and their stored value is dropped. */
export function retireLibraryView(): void {
  try {
    if (localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY) !== null) localStorage.removeItem(LIBRARY_VIEW_STORAGE_KEY);
  } catch { /* best-effort: storage may be unavailable; nothing reads the key */ }
}

export function loadHistoryStripLayout(): HistoryStripLayout {
  try {
    const raw = localStorage.getItem(HISTORY_STRIP_LAYOUT_STORAGE_KEY);
    if (raw === "rail" || raw === "horizontal" || raw === "sidebar") return raw;
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  return "rail";
}

export function loadGalleryScope(key: string): GalleryScope {
  try {
    const raw = localStorage.getItem(key);
    if (raw === "current-session" || raw === "all") return raw;
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  return "current-session";
}

export function loadCanvasExportBackground(): { mode: CanvasExportBackground; matteColor: HexColor } {
  if (typeof window === "undefined") return { mode: "alpha", matteColor: "#ffffff" };
  try {
    const raw = window.localStorage.getItem(CANVAS_EXPORT_BG_KEY);
    if (!raw) return { mode: "alpha", matteColor: "#ffffff" };
    const parsed = JSON.parse(raw) as Partial<{ mode: CanvasExportBackground; matteColor: string }>;
    const mode: CanvasExportBackground = parsed.mode === "matte" ? "matte" : "alpha";
    const matteColor: HexColor =
      typeof parsed.matteColor === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.matteColor)
        ? (parsed.matteColor as HexColor)
        : "#ffffff";
    return { mode, matteColor };
  } catch {
    return { mode: "alpha", matteColor: "#ffffff" };
  }
}

export function persistCanvasExportBackground(mode: CanvasExportBackground, matteColor: HexColor): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CANVAS_EXPORT_BG_KEY, JSON.stringify({ mode, matteColor }));
  } catch {
    /* ignore quota / unavailable */
  }
}

export function saveImageModel(model: ImageModel): void {
  try {
    localStorage.setItem(IMAGE_MODEL_STORAGE_KEY, model);
    // From the first save on, a saved model is a pick made under today's default (coreSelectionPersistence.migrateSavedOauthDefaultModel).
    localStorage.setItem(OAUTH_DEFAULT_MODEL_MIGRATED_KEY, "1");
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

/**
 * Once per device: until 2026-11-07 every lane defaulted to medium, and opening a form, reattaching a request or restoring a result
 * saved the panel's effort as if the user had picked it. A saved "medium" without the pick marker therefore says nothing about a
 * pick, so it is dropped and the lane defaults (none on the subscription lane, medium on the API-key lane) apply. Every save from
 * now on writes the marker, so a medium saved after this is kept. Launching writes nothing else.
 */
export function migrateSavedReasoningEffort(): void {
  try {
    if (localStorage.getItem(REASONING_LANE_DEFAULTS_MIGRATED_KEY) !== null) return;
    if (localStorage.getItem(REASONING_EFFORT_STORAGE_KEY) === "medium") localStorage.removeItem(REASONING_EFFORT_STORAGE_KEY);
  } catch { /* best-effort: storage may be unavailable; the saved value then stays as it is */ }
}

/** The effort the user picked and saved, or null while they have not picked one. */
export function loadSavedReasoningEffort(): ReasoningEffort | null {
  try {
    const raw = localStorage.getItem(REASONING_EFFORT_STORAGE_KEY);
    if (isReasoningEffort(raw)) return raw;
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  return null;
}

/** The saved effort, else the default of the lane the app starts on. */
export function loadReasoningEffort(provider?: string | null): ReasoningEffort {
  return loadSavedReasoningEffort() ?? defaultReasoningEffortFor(provider);
}

/** Forgets the saved pick (the pick marker stays), so the lane defaults apply again. */
export function clearSavedReasoningEffort(): void {
  try {
    localStorage.removeItem(REASONING_EFFORT_STORAGE_KEY);
  } catch { /* best-effort: storage may be unavailable */ }
}

export function saveReasoningEffort(effort: ReasoningEffort): void {
  try {
    localStorage.setItem(REASONING_EFFORT_STORAGE_KEY, effort);
    localStorage.setItem(REASONING_LANE_DEFAULTS_MIGRATED_KEY, "1");
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

/**
 * Sparse by design: an absent key means the user never touched that field, so
 * it keeps following the operator's configured default rather than a compiled
 * constant. See devlog 260825_novelai_negative_prompt_settings/020.
 */
export function loadNaiOverrides(): NaiOptionOverrides {
  try {
    const raw = localStorage.getItem(NAI_OPTIONS_STORAGE_KEY);
    return raw ? coerceNaiOverrides(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** Best-effort, like every other writer here: a quota failure is swallowed and
 *  the caller still updates in-memory state. */
export function saveNaiOverrides(overrides: NaiOptionOverrides): void {
  try {
    localStorage.setItem(NAI_OPTIONS_STORAGE_KEY, JSON.stringify(overrides));
  } catch { /* best-effort: storage may be full or unavailable */ }
}

export function loadWebSearchEnabled(): boolean {
  try {
    const raw = localStorage.getItem(WEB_SEARCH_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch { /* best-effort: storage may be unavailable; use the default */ }
  return DEFAULT_WEB_SEARCH_ENABLED;
}

export function saveWebSearchEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(WEB_SEARCH_STORAGE_KEY, String(enabled));
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

export type { VideoDefaults } from "./storeTypes";
import type { VideoDefaults } from "./storeTypes";

export const VIDEO_DEFAULTS_FALLBACK: VideoDefaults = { model: false, duration: 5, resolution: "480p", aspectRatio: "auto", singleRefMode: "image-to-video" };

export function loadVideoDefaults(): VideoDefaults {
  try {
    const raw = localStorage.getItem(VIDEO_DEFAULTS_STORAGE_KEY);
    if (!raw) return VIDEO_DEFAULTS_FALLBACK;
    const p = JSON.parse(raw) as Record<string, unknown>;
    return {
      model: normalizeVideoModelValue(p.model),
      duration: typeof p.duration === "number" ? p.duration : 5,
      resolution: p.resolution === "480p" || p.resolution === "720p" || p.resolution === "1080p" ? p.resolution : "480p",
      aspectRatio: typeof p.aspectRatio === "string" ? p.aspectRatio : "auto",
      singleRefMode: p.singleRefMode === "reference-to-video" ? "reference-to-video" : "image-to-video",
    };
  } catch {
    return VIDEO_DEFAULTS_FALLBACK;
  }
}

export function saveVideoDefaults(patch: Partial<VideoDefaults>): void {
  try {
    const current = loadVideoDefaults();
    localStorage.setItem(VIDEO_DEFAULTS_STORAGE_KEY, JSON.stringify({ ...current, ...patch }));
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

export function loadSelectedFilename(): string | null {
  try {
    const raw = localStorage.getItem(SELECTED_FILENAME_STORAGE_KEY);
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function saveSelectedFilename(filename: string | null): void {
  try {
    if (filename) localStorage.setItem(SELECTED_FILENAME_STORAGE_KEY, filename);
    else localStorage.removeItem(SELECTED_FILENAME_STORAGE_KEY);
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

export function loadActiveSessionId(): string | null {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_ID_STORAGE_KEY);
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function saveActiveSessionId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_SESSION_ID_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_SESSION_ID_STORAGE_KEY);
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}

export function formatSize(w: number, h: number): string {
  return `${w}x${h}`;
}

export function normalizeCount(value: number): Count {
  return normalizeGenerationCount(value);
}

export const SIZE_PRESET_VALUES = new Set<SizePreset>([
  "1024x1024",
  "1536x1024",
  "1024x1536",
  "1360x1024",
  "1024x1360",
  "1024x1280",
  "1824x1024",
  "1024x1824",
  "2048x2048",
  "2048x1152",
  "1152x2048",
  "3840x2160",
  "2160x3840",
  "auto",
  "custom",
]);

export function parseMetadataSize(size?: string | null): { preset?: SizePreset; w?: number; h?: number } {
  if (typeof size !== "string") return {};
  if (isSizePreset(size)) return { preset: size as SizePreset };
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) return {};
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return {};
  return { preset: "custom", w, h };
}

export function isQuality(value: unknown): value is Quality {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max";
}

export function isFormat(value: unknown): value is Format {
  return value === "png" || value === "jpeg" || value === "webp";
}

export function isModeration(value: unknown): value is Moderation {
  return value === "low" || value === "auto";
}

export function isProvider(value: unknown): value is Provider {
  return isCoreProviderId(value);
}

export function isPromptMode(value: unknown): value is "auto" | "direct" {
  return value === "auto" || value === "direct";
}

export function isSizePreset(value: unknown): value is SizePreset {
  return typeof value === "string" && (SIZE_PRESET_VALUES.has(value as SizePreset) || ratioTierFamilyOf(value) !== null);
}

/** The Grok lane's own size contract (GrokSizePicker): a ratio, "auto", and one of the three tiers. */
export function isGrokAspectRatio(value: unknown): value is string {
  return typeof value === "string" && (value === "auto" || /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(value));
}

export function isGrokResolution(value: unknown): value is "1k" | "1.5k" | "2k" {
  return value === "1k" || value === "1.5k" || value === "2k";
}

export type { GenerationDefaults } from "./storeTypes";
import type { GenerationDefaults } from "./storeTypes";

import { sanitizeMpwDraft } from "../lib/mpwPreferences";

export function loadGenerationDefaults(): GenerationDefaults {
  try {
    const raw = localStorage.getItem(GENERATION_DEFAULTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: GenerationDefaults = {};
    if (isProvider(parsed.provider)) out.provider = parsed.provider;
    // Comfy selections are runtime workflow ids, so they cannot live in the
    // generated ImageModel union and were the only lane whose choice did not
    // survive a reload — the provider came back and the workflow did not.
    if (typeof parsed.comfyWorkflow === "string" || parsed.comfyWorkflow === null) {
      out.comfyWorkflow = parsed.comfyWorkflow as string | null;
    }
    if (typeof parsed.comfyVideoWorkflow === "string" || parsed.comfyVideoWorkflow === null) {
      out.comfyVideoWorkflow = parsed.comfyVideoWorkflow as string | null;
    }
    if ("imageToolModel" in parsed) {
      out.imageToolModel = parsed.provider === "api" && isImageToolModel(parsed.imageToolModel) ? parsed.imageToolModel : null;
    }
    if (isQuality(parsed.quality)) out.quality = normalizeImageQuality(parsed.provider, out.imageToolModel, parsed.quality);
    if (isSizePreset(parsed.sizePreset)) out.sizePreset = parsed.sizePreset;
    if (typeof parsed.customW === "number" && Number.isFinite(parsed.customW)) {
      out.customW = parseRequestedCustomSide(parsed.customW, 1920);
    }
    if (typeof parsed.customH === "number" && Number.isFinite(parsed.customH)) {
      out.customH = parseRequestedCustomSide(parsed.customH, 1088);
    }
    // Read both saved Grok size fields so reloads and later settings saves retain them.
    if (isGrokAspectRatio(parsed.grokAspectRatio)) out.grokAspectRatio = parsed.grokAspectRatio;
    if (isGrokResolution(parsed.grokResolution)) out.grokResolution = parsed.grokResolution;
    if (isFormat(parsed.format)) out.format = parsed.format;
    if (isModeration(parsed.moderation)) out.moderation = parsed.moderation;
    if (typeof parsed.count === "number") out.count = normalizeCount(parsed.count);
    if (typeof parsed.multimode === "boolean") out.multimode = parsed.multimode;
    if (typeof parsed.multimodeMaxImages === "number") {
      out.multimodeMaxImages = normalizeCount(parsed.multimodeMaxImages);
    }
    if (isPromptMode(parsed.promptMode)) out.promptMode = parsed.promptMode;
    if (typeof parsed.prompt === "string") out.prompt = parsed.prompt;
    if (typeof parsed.negativePrompt === "string") out.negativePrompt = parsed.negativePrompt;
    const insertedPrompts = normalizeInsertedPromptArray(parsed.insertedPrompts);
    if (insertedPrompts) out.insertedPrompts = insertedPrompts;
    // Drop presetIds: the built-in presets are gone, so a stored selection names nothing.
    // Historical generated-image XMP keeps those ids through its unchanged server parser.
    return sanitizeMpwDraft(out);
  } catch {
    return {};
  }
}

export function saveGenerationDefaultsPatch(patch: GenerationDefaults): void {
  try {
    const current = loadGenerationDefaults();
    localStorage.setItem(
      GENERATION_DEFAULTS_STORAGE_KEY,
      JSON.stringify(sanitizeMpwDraft({ ...current, ...patch })),
    );
  } catch { /* best-effort: storage may be unavailable or over quota */ }
}
