/**
 * Selecting cut-outs of a library image and editing only that part: the vocabulary both sides share.
 *
 * A selection names the library image, the cut-outs that were chosen (by index: names repeat), whether the edit is the
 * outside of them, and how wide the soft edge of the edited area is. The server builds the masks from it; nothing else
 * (no image, no mask) travels with the request.
 */

export const SEGMENT_EDGES = ["narrow", "normal", "wide"] as const;
export type SegmentEdge = (typeof SEGMENT_EDGES)[number];
export const DEFAULT_SEGMENT_EDGE: SegmentEdge = "normal";

/**
 * How far the chosen area grows (`grow`) and how far its edge fades (`feather`), in pixels of the 1024 px frame the cut-outs
 * were placed in. `grow` stays at least two pixels above `feather` so that the fade never reaches into what was chosen.
 */
export const SEGMENT_EDGE_PIXELS: Readonly<Record<SegmentEdge, { readonly grow: number; readonly feather: number }>> = {
  narrow: { grow: 4, feather: 2 },
  normal: { grow: 8, feather: 4 },
  wide: { grow: 24, feather: 8 },
};

export interface SegmentSelection {
  /** Library file the cut-outs were made from (a flat library file name, never a cut-out path). */
  readonly source: string;
  /** `index` of each chosen cut-out in the manifest, without repeats. */
  readonly indexes: readonly number[];
  /** Edit everything except the chosen cut-outs. */
  readonly invert: boolean;
  readonly edge: SegmentEdge;
}

/** How a lane turns the chosen area into an edit. `mask`: the lane gets the area as an edit mask. `composite`: it gets none and the result is blended back. */
export type SegmentEditMode = "mask" | "composite";

/** The two facts about a lane that decide how a selection edit runs (the registry's `supports` for the edit surface). */
export interface LaneEditSupport { readonly supported: boolean; readonly mask: boolean }

/**
 * `mask` when the lane takes an edit mask, `composite` when it edits without one, null when it does not edit pictures. The
 * server decides with this from the registry; the UI uses the same rule on the lane data it already has, to tell the person
 * which of the two will happen before the request is made.
 */
export function segmentEditMode(support: LaneEditSupport | null | undefined): SegmentEditMode | null {
  if (!support?.supported) return null;
  return support.mask ? "mask" : "composite";
}

/** The codes a selection edit is refused with (HTTP status in brackets), all before any provider is called. */
export const SELECTION_REFUSALS = {
  SELECTION_INVALID: 400,
  SELECTION_WITH_IMAGE: 400,
  SELECTION_EMPTY: 400,
  SELECTION_SOURCE_INVALID: 400,
  SELECTION_SOURCE_NOT_FOUND: 404,
  SELECTION_SOURCE_TOO_LARGE: 400,
  SELECTION_LANE_UNSUPPORTED: 400,
  SEGMENT_NOT_FOUND: 404,
  SEGMENT_NOT_PLACED: 409,
} as const;
export type SelectionRefusalCode = keyof typeof SELECTION_REFUSALS;
/** After the provider answered: the answer could not be blended into the original, so nothing was saved (the answer is kept for recovery). */
export const SELECTION_COMPOSITE_FAILED = "SELECTION_COMPOSITE_FAILED";

export function isSelectionRefusal(code: unknown): code is SelectionRefusalCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(SELECTION_REFUSALS, code);
}

/** One cut-out as the segments answer lists it, as far as selecting needs it. `place` absent: not looked for yet; null: not found. */
export interface PlacedSegmentLike {
  readonly index: number;
  readonly name: string;
  readonly place?: { readonly x: number; readonly y: number } | null | undefined;
  readonly areaRatio?: number | undefined;
}

/** A cut-out can be selected only when its position is known. */
export const isPlacedSegment = (item: Pick<PlacedSegmentLike, "place">): boolean => item.place != null;

/** An older cache (no positions recorded yet): ask `POST /api/segments/locate` once before offering the selection. */
export function segmentsNeedLocating(state: { readonly placementVersion?: number | undefined }): boolean {
  return state.placementVersion === undefined;
}

/**
 * The share of the picture the chosen cut-outs cover, from the shares the segments answer lists. Cut-outs overlap (a woman holds her
 * nose), so this is an upper bound and a rough number; the edit's answer carries the exact one. Clamped to 0..1.
 */
export function estimateEditedShare(items: readonly Pick<PlacedSegmentLike, "areaRatio">[], invert: boolean): number {
  const sum = items.reduce((total, item) => total + (item.areaRatio ?? 0), 0), covered = Math.min(1, Math.max(0, sum));
  return invert ? 1 - covered : covered;
}

const MAX_HINT_NAMES = 8;
const MAX_NAME_CHARS = 60;
const cleanName = (name: string): string => name.replace(/[\u0000-\u001f\u007f"`\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS);

/**
 * A sentence that names the chosen regions, for the person to read and to send with their instruction. The server never adds it:
 * what the UI shows is what is sent. Region names come from the cut-out service (English words, not always right), so the sentence
 * says "marked" and names only what the person ticked.
 */
export function selectionPromptHint(names: readonly string[], invert: boolean): string {
  const unique = [...new Set(names.map(cleanName).filter(Boolean))], shown = unique.slice(0, MAX_HINT_NAMES);
  if (!shown.length) return "";
  const list = shown.join(", ") + (unique.length > shown.length ? `, and ${unique.length - shown.length} more` : "");
  return invert ? `Apply the change everywhere except the marked regions (${list}), which stay as they are.`
    : `Apply the change only inside the marked regions (${list}); keep everything else as it is.`;
}

/** The instruction followed by the hint, one blank line apart; the instruction alone when there is no hint. */
export function composeSelectionPrompt(instruction: string, names: readonly string[], invert: boolean): string {
  const hint = selectionPromptHint(names, invert), text = instruction.trim();
  return hint ? (text ? `${text}\n\n${hint}` : hint) : text;
}

/** The `selection` value of an edit request: indexes sorted and without repeats, an unknown edge replaced by the default. */
export function buildSegmentSelection(input: { source: string; indexes: readonly number[]; invert?: boolean | undefined; edge?: string | undefined }): SegmentSelection {
  const edge = (SEGMENT_EDGES as readonly string[]).includes(input.edge ?? "") ? (input.edge as SegmentEdge) : DEFAULT_SEGMENT_EDGE;
  return { source: input.source, indexes: [...new Set(input.indexes)].sort((a, b) => a - b), invert: input.invert === true, edge };
}

/** What `POST /api/edit` answers about a selection edit, besides the usual fields. */
export interface SegmentEditAnswer {
  readonly mode: SegmentEditMode;
  readonly indexes: readonly number[];
  readonly names: readonly string[];
  /** Exact share of the picture that was edited (the grown area), 0..1. */
  readonly editedFraction: number;
  /** Size of the original, which is also the size of the saved result. */
  readonly width: number;
  readonly height: number;
  /** How the provider's picture was lined up with the original; null if no comparison could be made. `doubtful`: the kept area did not match well. */
  readonly alignment: { readonly mapping: "fill" | "cover" | "contain"; readonly score: number | null; readonly doubtful: boolean; readonly searched: boolean } | null;
}
