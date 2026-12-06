/**
 * Picking cut-outs on a picture to edit only that part: what the dialog decides without touching the page or the network.
 *
 * The segments answer lists each cut-out with where it sits in the 1024 px frame the cut-outs were made from (`place`) and how much
 * of the frame it covers (`areaRatio`). From those this works out which cut-out a press lands on (the smallest one that holds the point,
 * so a nose wins over the woman that contains it), how a press toggles and widens the selection, and what the edit request says.
 */
import {
  SELECTION_COMPOSITE_FAILED, buildSegmentSelection, composeSelectionPrompt, estimateEditedShare, isPlacedSegment, isSelectionRefusal, segmentEditMode,
  type SegmentEdge, type SegmentEditMode, type SegmentSelection, type SelectionRefusalCode,
} from "../../../shared/segments/selection";
import type { SegmentEditKey } from "../i18n/segmentEdit";
import { PROVIDER_SURFACE_SUPPORT } from "../generated/providers";
import { isSolidAt, solidShare, type AlphaGrid } from "./segmentAlpha";
import type { SegmentItem, SegmentView } from "./segments";

/** A cut-out under this share of the picture is a speck: it is left out of the list and never picked by pressing. */
export const TINY_SEGMENT_SHARE = 0.002;

export interface SegmentPlace { readonly x: number; readonly y: number }
export interface PlacedSegmentItem extends SegmentItem { readonly place?: SegmentPlace | null | undefined }
export interface SegmentFrame { readonly width: number; readonly height: number }

/** A segments answer as far as selecting needs it. `frame` and `placementVersion` are absent from an answer made before positions were recorded. */
export interface SegmentSelectionSource {
  readonly items: readonly PlacedSegmentItem[];
  readonly frame: SegmentFrame | null;
  readonly placementVersion: number | undefined;
}

/** The selecting view of a segments answer; null while the answer is not a finished one. */
export function selectionSourceOf(view: SegmentView | undefined): SegmentSelectionSource | null {
  if (view?.state !== "ready") return null;
  const extra = view as SegmentView & { frame?: { width?: unknown; height?: unknown }; placementVersion?: unknown };
  const frame = extra.frame && typeof extra.frame.width === "number" && typeof extra.frame.height === "number" && extra.frame.width > 0 && extra.frame.height > 0
    ? { width: extra.frame.width, height: extra.frame.height } : null;
  return { items: view.items, frame, placementVersion: typeof extra.placementVersion === "number" ? extra.placementVersion : undefined };
}

export const isTinySegment = (item: Pick<PlacedSegmentItem, "areaRatio">): boolean => item.areaRatio !== undefined && item.areaRatio < TINY_SEGMENT_SHARE;

/** The cut-outs the dialog lists: specks left out. Cut-outs whose position is unknown stay in the list (unselectable). */
export const listedSegments = (items: readonly PlacedSegmentItem[]): PlacedSegmentItem[] => items.filter(item => !isTinySegment(item));

export const isSelectable = (item: PlacedSegmentItem): boolean => isPlacedSegment(item) && !isTinySegment(item);

/** The listed cut-outs grouped by name, in the order the names first appear. Names repeat (three `ears`), so a cut-out is always identified by its index. */
export function groupByName(items: readonly PlacedSegmentItem[]): Array<{ name: string; segments: PlacedSegmentItem[] }> {
  const groups = new Map<string, PlacedSegmentItem[]>();
  for (const item of items) groups.set(item.name, [...(groups.get(item.name) ?? []), item]);
  return [...groups].map(([name, segments]) => ({ name, segments }));
}

/** Where a cut-out sits on the picture, in percent of the picture's width and height. */
export interface ShapeBox { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

export function shapeBox(item: PlacedSegmentItem, frame: SegmentFrame): ShapeBox | null {
  if (!item.place) return null;
  return { left: (item.place.x / frame.width) * 100, top: (item.place.y / frame.height) * 100,
    width: (item.width / frame.width) * 100, height: (item.height / frame.height) * 100 };
}

export interface ShapeEntry { readonly item: PlacedSegmentItem; readonly grid: AlphaGrid }

/**
 * The cut-outs that hold the point (`u`, `v` as fractions 0..1 of the picture), smallest first: by the area of the shape itself, not its box, so a
 * ring around a hole does not outrank what is inside it. Ties go to the lower index, so the answer does not depend on the list order.
 */
export function hitStack(point: { readonly u: number; readonly v: number }, frame: SegmentFrame, entries: readonly ShapeEntry[]): PlacedSegmentItem[] {
  const x = point.u * frame.width, y = point.v * frame.height;
  return entries.filter(({ item, grid }) => isSelectable(item) && item.place != null
    && isSolidAt(grid, (x - item.place.x) / item.width, (y - item.place.y) / item.height))
    .map(({ item, grid }) => ({ item, area: solidShare(grid) * item.width * item.height }))
    .sort((a, b) => a.area - b.area || a.item.index - b.item.index).map(entry => entry.item);
}

/** What the last press chose: the cut-outs under the point, smallest first, and which of them is selected now. */
export interface PickTrace { readonly stack: readonly number[]; readonly level: number }
export interface PickResult { readonly selected: readonly number[]; readonly trace: PickTrace | null }

/**
 * A press: the smallest cut-out under the point is added, or removed when it was already selected. A press on the same spot as the last one
 * (the same stack) takes away what that press chose, however far the "widen" chip has taken it since: otherwise the highlighted piece
 * under the pointer could not be undone by pressing it. Nothing under the point: nothing changes.
 */
export function pressSelect(selected: readonly number[], stack: readonly number[], trace: PickTrace | null = null): PickResult {
  const first = stack[0];
  if (first === undefined) return { selected, trace: null };
  const current = trace && trace.stack.length === stack.length && trace.stack.every((index, position) => index === stack[position]) ? trace.stack[trace.level] : undefined;
  if (current !== undefined && selected.includes(current)) return { selected: selected.filter(index => index !== current), trace: null };
  if (selected.includes(first)) return { selected: selected.filter(index => index !== first), trace: null };
  return { selected: [...selected, first], trace: { stack, level: 0 } };
}

/** The cut-out the "widen" chip would pick next (the next larger one under the last press), or null when there is none. */
export const widenTarget = (trace: PickTrace | null): number | null => (trace ? trace.stack[trace.level + 1] ?? null : null);

/** Widen: the cut-out the last press chose gives way to the next larger one under the same point. */
export function widenSelect(selected: readonly number[], trace: PickTrace | null): PickResult {
  const next = widenTarget(trace);
  if (!trace || next === null) return { selected, trace };
  const current = trace.stack[trace.level];
  return { selected: [...selected.filter(index => index !== current && index !== next), next], trace: { stack: trace.stack, level: trace.level + 1 } };
}

/** A checkbox in the list: the cut-out is added or removed. */
export const toggleIndex = (selected: readonly number[], index: number): number[] =>
  selected.includes(index) ? selected.filter(value => value !== index) : [...selected, index];

export interface SelectionSummary {
  readonly items: readonly PlacedSegmentItem[];
  /** The names of the chosen cut-outs, once each, in the order they were chosen. */
  readonly names: readonly string[];
  /** Whole percent of the picture that will be edited (about: the edge grows it), never below 1 while something is selected; `underOne` when the share was under 1%. */
  readonly percent: number;
  readonly underOne: boolean;
  /** Something is selected but the cut-outs cover the whole picture and the outside was asked for: nothing is left to edit, so the edit cannot be sent. Only claimed from measured coverage, never from the sum of shares. */
  readonly empty: boolean;
}

/**
 * `covered` is the share of the picture the chosen cut-outs cover together (see lib/segmentCoverage.ts), or null while it is not known. Without it the number
 * is an upper bound from the listed shares (they are added up for the inside; the outside is what the biggest cut-out leaves), because cut-outs overlap and
 * a sum would claim a woman and her nose as two pieces of the picture. Such a number only informs and never blocks: that is the measured coverage's call.
 */
export function summarizeSelection(items: readonly PlacedSegmentItem[], selected: readonly number[], invert: boolean, covered: number | null = null): SelectionSummary {
  const chosen = selected.map(index => items.find(item => item.index === index)).filter((item): item is PlacedSegmentItem => item !== undefined);
  if (!chosen.length) return { items: chosen, names: [], percent: 0, underOne: false, empty: false };
  const share = covered !== null ? (invert ? 1 - covered : covered) : invert ? Math.max(0, 1 - Math.max(...chosen.map(item => item.areaRatio ?? 0))) : estimateEditedShare(chosen, false);
  const percent = Math.round(share * 100);
  return { items: chosen, names: [...new Set(chosen.map(item => item.name))], percent: Math.min(100, Math.max(percent, 1)), underOne: share > 0 && percent < 1,
    empty: covered !== null && invert && share === 0 };
}

/** Lanes whose account or own key pays for a partial edit. A credit lane is never picked for the person. */
export const PARTIAL_EDIT_LANES = ["oauth", "grok", "api", "grok-api", "agy", "gemini-api"] as const;
export type PartialEditLane = (typeof PARTIAL_EDIT_LANES)[number];
export const DEFAULT_PARTIAL_EDIT_LANE: PartialEditLane = "oauth";

const editSupportOf = (provider: string) => (PROVIDER_SURFACE_SUPPORT as Record<string, { edit?: { supported: boolean; mask: boolean } }>)[provider]?.edit;

/** What the app knows of the two accounts (see lib/accountConnection.ts); an account that is not read yet is not held against the lane. */
export interface AccountStates { readonly chatgpt?: string; readonly grok?: string }
const ACCOUNT_OF_LANE: Readonly<Record<string, "chatgpt" | "grok" | undefined>> = { oauth: "chatgpt", grok: "grok" };
const hasNoSession = (status: string | undefined): boolean => status === "not_connected" || status === "expired";

/**
 * The lane a partial edit runs on: the lane the workspace is on when it can do this, is paid by the person's own account or key, and (for
 * the two account lanes) the account is connected; otherwise a connected account lane (ChatGPT first); otherwise the ChatGPT account, and
 * `unavailable` says nothing is connected, so the dialog tells the person before they press the button instead of after it failed.
 */
export function partialEditLane(current: string, accounts: AccountStates = {}): { lane: PartialEditLane; switched: boolean; mode: SegmentEditMode; unavailable: boolean } {
  const usable = (lane: string) => {
    const account = ACCOUNT_OF_LANE[lane];
    return (PARTIAL_EDIT_LANES as readonly string[]).includes(lane) && segmentEditMode(editSupportOf(lane)) !== null && !(account && hasNoSession(accounts[account]));
  };
  const found = [current, "oauth", "grok"].find(usable);
  const lane = (found ?? DEFAULT_PARTIAL_EDIT_LANE) as PartialEditLane;
  return { lane, switched: lane !== current, mode: segmentEditMode(editSupportOf(lane)) ?? "mask", unavailable: found === undefined };
}

export const payerKeyOf = (lane: PartialEditLane) => ({
  oauth: "payerOauth", api: "payerApi", grok: "payerGrok", "grok-api": "payerGrokApi", agy: "payerAgy", "gemini-api": "payerGeminiApi",
} as const)[lane];

/** The settings of the workspace's own lane that ride along when the edit runs on that same lane; another lane gets its own defaults. */
export interface WorkspaceEditSettings {
  readonly provider: string;
  readonly model?: string | null | undefined;
  readonly quality?: string | undefined;
  readonly moderation?: string | undefined;
  readonly imageToolModel?: string | null | undefined;
  readonly reasoningEffort?: string | undefined;
}

export interface SelectionEditInput {
  readonly requestId: string;
  readonly source: string;
  readonly indexes: readonly number[];
  readonly names: readonly string[];
  readonly invert: boolean;
  readonly edge: SegmentEdge;
  readonly instruction: string;
  readonly lane: PartialEditLane;
  readonly workspace: WorkspaceEditSettings;
}

/** The text that is sent: the instruction and the sentence that names the chosen regions. The server sends exactly this on. */
export const sentPrompt = (instruction: string, names: readonly string[], invert: boolean): string => composeSelectionPrompt(instruction, names, invert);

/**
 * The `POST /api/edit` body of a partial edit: the selection and the prompt, never an image or a mask (the server reads the library file and
 * makes both). Lane settings ride along only when the lane is the workspace's own, so a model id of another lane is never sent to this one.
 */
export function selectionEditRequest(input: SelectionEditInput): Record<string, unknown> {
  const own = input.workspace.provider === input.lane;
  const { workspace } = input;
  return {
    requestId: input.requestId,
    prompt: sentPrompt(input.instruction, input.names, input.invert),
    provider: input.lane,
    n: 1,
    selection: buildSegmentSelection({ source: input.source, indexes: input.indexes, invert: input.invert, edge: input.edge }) satisfies SegmentSelection,
    ...(own && workspace.model ? { model: workspace.model } : {}),
    ...(own && workspace.quality ? { quality: workspace.quality } : {}),
    ...(own && workspace.moderation ? { moderation: workspace.moderation } : {}),
    ...(own && input.lane === "api" && workspace.imageToolModel ? { imageToolModel: workspace.imageToolModel } : {}),
    ...(own && workspace.reasoningEffort ? { reasoningEffort: workspace.reasoningEffort } : {}),
  };
}

/** Why the run button is off, or null when the edit can be sent. */
export function runProblem(input: { selectedCount: number; instruction: string }): "nothingSelected" | "noInstruction" | null {
  if (input.selectedCount === 0) return "nothingSelected";
  return input.instruction.trim() ? null : "noInstruction";
}

/** The CSS mask layers that draw some cut-outs on the picture: each cut-out PNG placed by percent. `outside` draws everything but them. */
export interface ShapeMaskStyle { readonly maskImage: string; readonly maskPosition: string; readonly maskSize: string; readonly maskComposite: string }

export function shapeMaskStyle(items: readonly PlacedSegmentItem[], frame: SegmentFrame, outside: boolean): ShapeMaskStyle {
  const layers = items.flatMap(item => { const box = shapeBox(item, frame); return box ? [{ url: item.url, box }] : []; });
  const image = layers.map(layer => `url("${layer.url.replace(/["\\\n]/g, "")}")`), position = layers.map(({ box }) =>
    `${box.width >= 100 ? 0 : (box.left / (100 - box.width)) * 100}% ${box.height >= 100 ? 0 : (box.top / (100 - box.height)) * 100}%`);
  const size = layers.map(({ box }) => `${box.width}% ${box.height}%`), composite = layers.map(() => "add");
  if (!outside) return { maskImage: image.join(", "), maskPosition: position.join(", "), maskSize: size.join(", "), maskComposite: composite.join(", ") };
  // The whole picture first (subtracting what the layers below it hold), then the cut-outs that are taken away.
  return { maskImage: ["linear-gradient(#000, #000)", ...image].join(", "), maskPosition: ["0% 0%", ...position].join(", "),
    maskSize: ["100% 100%", ...size].join(", "), maskComposite: ["subtract", ...composite].join(", ") };
}

/**
 * The fill of the marks drawn over the picture (each sits inside a mask made by `shapeMaskStyle`): thin stripes in the app's two tones, so a picked
 * area shows on a dark picture, a light one and a white one alike, with the picture visible between the stripes. The outside, which covers more, is sparser.
 */
export const SELECTION_MARKS = {
  picked: "repeating-linear-gradient(135deg, var(--bg) 0 1px, var(--text) 1px 2px, transparent 2px 12px)",
  outside: "repeating-linear-gradient(135deg, var(--bg) 0 1px, var(--text) 1px 2px, transparent 2px 18px)",
  hover: "repeating-linear-gradient(135deg, var(--text) 0 1px, transparent 1px 10px)",
} as const;

const REFUSAL_TEXT: Readonly<Record<SelectionRefusalCode | typeof SELECTION_COMPOSITE_FAILED, SegmentEditKey>> = {
  SELECTION_INVALID: "errGeneric", SELECTION_WITH_IMAGE: "errGeneric", SELECTION_EMPTY: "errEmpty", SELECTION_SOURCE_INVALID: "errSource",
  SELECTION_SOURCE_NOT_FOUND: "errSource", SELECTION_SOURCE_TOO_LARGE: "errTooLarge", SELECTION_LANE_UNSUPPORTED: "errLane",
  SEGMENT_NOT_FOUND: "errNotFound", SEGMENT_NOT_PLACED: "errNotPlaced", SELECTION_COMPOSITE_FAILED: "errComposite",
};

/** The dialog's own sentence for a refusal of a partial edit, or null for any other failure (those go through the app's usual error handling). */
export function selectionErrorKey(code: unknown): SegmentEditKey | null {
  if (code === SELECTION_COMPOSITE_FAILED) return REFUSAL_TEXT.SELECTION_COMPOSITE_FAILED;
  return isSelectionRefusal(code) ? REFUSAL_TEXT[code] : null;
}
