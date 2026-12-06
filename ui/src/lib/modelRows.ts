import type { ModelCapability } from "../../../shared/capability/schema";
import type { ComfyLaneModel } from "./api-comfy";
import { isComfyModelAvailable } from "./comfyDisplay";
import { COMFY_VIDEO_VALUE_PREFIX, VIDEO_MODEL_OPTIONS, VIDEO_VALUE_PREFIX } from "./imageModels";
import type { LaneCatalogSnapshot } from "./laneCatalog";
import type { ListGroup, ListItem } from "./laneRows";
import { capabilityForSelection } from "./modelCapabilitySelectors";
import { chipsOf, type ModelChipKind, type RowChipContext } from "./modelRowChips";
import { REASONING_EFFORT_OPTIONS, type ReasoningEffort } from "./reasoning";

/**
 * The model list of the generation selector, built without React (the lane list is in laneRows.ts). Every row carries the
 * billing chips of the thing it selects; a row no capability backs (video, ComfyUI workflows) says "not verified".
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

// Re-exported from the resolver module so the option rows below and the selected-value computation can never drift
// onto two different encodings.
export const VIDEO_PREFIX = VIDEO_VALUE_PREFIX;
export const COMFY_VIDEO_PREFIX = COMFY_VIDEO_VALUE_PREFIX;
export const EFFORT_PREFIX = "effort:";

const UNVERIFIED: readonly ModelChipKind[] = ["unverified"];

function row(item: Omit<ListItem, "chips" | "note" | "sub">, chips: readonly ModelChipKind[], note?: string | undefined): ListItem {
  return { ...item, ...(note ? { note } : {}), chips };
}

/** Chips for a model of one lane, by the capability list. */
export function modelChipsFor(
  capabilities: readonly ModelCapability[] | null | undefined,
  lane: string,
  context: RowChipContext,
): (model: string) => readonly ModelChipKind[] {
  return (model) => chipsOf(capabilities ? capabilityForSelection(capabilities, { provider: lane, model }, lane) : undefined, context);
}

export interface ComfyRow { id: string; label: string; disabled: boolean; reason: string | undefined }

/**
 * An offline workflow stays listed but unselectable: removing it reads as "my workflow disappeared", while leaving it live
 * would start a generation that is guaranteed to fail.
 */
export function comfyRowsOf(
  provider: string,
  snapshot: LaneCatalogSnapshot,
  t: Translate,
): { image: ComfyRow[]; video: ComfyRow[] } {
  if (provider !== "comfy") return { image: [], video: [] };
  const lane = snapshot.catalog?.comfy;
  const unusable = (entry: ComfyLaneModel) => snapshot.phase !== "ready" || lane?.status !== "ready" || !isComfyModelAvailable(entry);
  const toRow = (entry: ComfyLaneModel): ComfyRow => ({
    id: entry.id,
    label: entry.description?.endsWith("(offline)") ? `${entry.label} — ${t("comfy.statusOffline")}` : entry.label,
    disabled: unusable(entry),
    // No invented reason: if the server does not lock the row, there is nothing to explain.
    reason: entry.lockReason,
  });
  const comfyLane = lane?.models ?? { image: [], video: [] };
  return { image: comfyLane.image.map(toRow), video: comfyLane.video.map(toRow) };
}

export interface CoreModelRowsInput {
  readonly t: Translate;
  readonly provider: string;
  readonly videoModel: string | false;
  readonly coreModels: ReadonlyArray<{ value: string; shortLabel: string }>;
  readonly comfy: { image: ComfyRow[]; video: ComfyRow[] };
  /** The lane offers the video rows (the Grok lanes with video models in the catalog), or a video model is already selected. */
  readonly showVideoRows: boolean;
  readonly isGptFamily: boolean;
  readonly reasoningEffort: ReasoningEffort;
  readonly coreModelValue: string;
  readonly chipsFor: (model: string) => readonly ModelChipKind[];
}

function comfyImageItems({ comfy }: CoreModelRowsInput): ListItem[] {
  return comfy.image.map((entry) => row(
    { value: entry.id, label: entry.label, ...(entry.disabled ? { disabled: true } : {}) }, UNVERIFIED, entry.reason));
}

function comfyVideoItems({ t, comfy }: CoreModelRowsInput): ListItem[] {
  // Stacked regardless of the reason line: workflow names are user-chosen and routinely outrun the portal, and this is what
  // lets the label wrap instead of truncating mid-word.
  return comfy.video.map((entry) => row({
    value: `${COMFY_VIDEO_PREFIX}${entry.id}`,
    label: entry.label,
    stacked: true,
    ...(entry.reason ? { title: entry.reason } : {}),
    ...(entry.disabled ? { disabled: true } : {}),
  }, UNVERIFIED, entry.reason ? t("comfy.videoCatalogShort") : undefined));
}

function videoItems(input: CoreModelRowsInput): ListItem[] {
  return VIDEO_MODEL_OPTIONS.map((option) =>
    row({ value: `${VIDEO_PREFIX}${option.value}`, label: option.shortLabel }, input.chipsFor(option.value)));
}

function effortItems({ reasoningEffort }: CoreModelRowsInput): ListItem[] {
  return REASONING_EFFORT_OPTIONS.map((option) => ({
    value: `${EFFORT_PREFIX}${option.value}`,
    label: option.shortLabel,
    note: option.value === reasoningEffort ? "●" : undefined,
  }));
}

/** Comfy models are registered workflows, so they come from the live catalog, never from the static GPT list. */
function imageItems(input: CoreModelRowsInput): ListItem[] {
  if (input.provider === "comfy") return comfyImageItems(input);
  return input.coreModels.map((option) => row({ value: option.value, label: option.shortLabel }, input.chipsFor(option.value)));
}

export function buildCoreModelGroups(input: CoreModelRowsInput): ListGroup[] {
  const { t, provider, comfy, showVideoRows, isGptFamily, coreModelValue } = input;
  const modelGroups: ListGroup[] = [{ label: t("model.imageModels"), items: imageItems(input) }];
  if (provider === "comfy" && comfy.video.length > 0) modelGroups.push({ label: t("model.videoModels"), items: comfyVideoItems(input) });
  if (showVideoRows) modelGroups.push({ label: t("model.videoModels"), items: videoItems(input) });
  if (isGptFamily) modelGroups.push({ label: t("sidebar.reasoningLabel"), items: effortItems(input) });
  // Lane-gated selection can still point at a row this lane no longer lists (a deleted ComfyUI workflow is still a legal
  // value); a row for it keeps the trigger from going blank.
  const listedValues = new Set(modelGroups.flatMap((group) => group.items.map((item) => item.value)));
  if (coreModelValue && !listedValues.has(coreModelValue)) {
    modelGroups.unshift({
      items: [{
        value: coreModelValue,
        label: coreModelValue.includes(":") ? coreModelValue.split(":").slice(1).join(":") : coreModelValue,
        title: t("model.unavailable"),
        ...(provider === "comfy" || (!showVideoRows && coreModelValue.startsWith(VIDEO_PREFIX)) ? { disabled: true } : {}),
      }],
    });
  }
  return modelGroups;
}
