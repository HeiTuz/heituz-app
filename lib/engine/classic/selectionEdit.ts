import { z } from "zod";
import { DEFAULT_SEGMENT_EDGE, SEGMENT_EDGES, segmentEditMode, type SegmentEditAnswer, type SegmentEditMode, type SegmentSelection } from "../../../shared/segments/selection.js";
import { gptImageSizeProblem, GPT_IMAGE_MAX_EDGE, GPT_IMAGE_MAX_PIXELS, GPT_IMAGE_MAX_RATIO, GPT_IMAGE_MIN_PIXELS, GPT_IMAGE_SIDE_STEP } from "../../gptImageSize.js";
import { getProviderSurfaceSupport } from "../../providers/derive.js";
import { buildSelectionMasks, SelectionError, type SelectionMasks } from "../../segments/selectionMask.js";
import { sha256Base64 } from "../hash.js";
import { makeGenerationCanceledError } from "../../generationCancel.js";
import type { MaskedEditAlignment } from "../../maskedEditAlign.js";

/**
 * `POST /api/edit` with a `selection`: the request names a library image and cut-outs of it, the server makes the image and
 * the masks. Everything that can refuse a selection happens in `planSelectionEdit`, before the request is planned, counted
 * or sent; what comes out is fixed for the whole run.
 */
const selectionSchema = z.object({
  source: z.string().min(1).max(4096),
  indexes: z.array(z.number().int().nonnegative()).min(1).max(200),
  invert: z.boolean().default(false),
  edge: z.enum(SEGMENT_EDGES).default(DEFAULT_SEGMENT_EDGE),
}).strict();

/** The selection in a request body, checked. Throws a 400 for a shape that is not one. */
export function parseSelection(raw: unknown): SegmentSelection {
  const parsed = selectionSchema.safeParse(raw);
  if (!parsed.success) throw new SelectionError("SELECTION_INVALID", 400, "selection must be { source, indexes[], invert?, edge? }");
  return { ...parsed.data, indexes: [...new Set(parsed.data.indexes)].sort((a, b) => a - b) };
}

/**
 * How the lane takes the chosen area. A lane that accepts an edit mask gets it (`mask`); one that edits without a mask gets none
 * and its result is blended back (`composite`). Null: the lane does not edit pictures at all (the route's lane refusals apply).
 */
export function selectionModeFor(provider: string): SegmentEditMode | null {
  return segmentEditMode(getProviderSurfaceSupport(provider, "edit"));
}

const STEP = GPT_IMAGE_SIDE_STEP;

/**
 * The size the edit asks for. The GPT lanes take only sizes in steps of 16 inside fixed limits, so the source's own size is used
 * when it qualifies and otherwise the nearest one with the same ratio (rounded up when the picture is below the pixel minimum,
 * down when above the maximum); a ratio they cannot make is left to `auto`. The Grok lanes get `auto` as well: they follow the first
 * input's shape, and a stated size would be turned into the nearest aspect ratio they list (and a resolution), which can force a
 * shape the picture does not have (4:5 becomes 3:4). The other lanes get the source's size and place the result by the shape of the
 * first input.
 */
export function selectionSizeFor(provider: string, width: number, height: number): string {
  if (provider === "grok" || provider === "grok-api") return "auto";
  if (provider !== "oauth" && provider !== "api") return `${width}x${height}`;
  if (!gptImageSizeProblem(`${width}x${height}`)) return `${width}x${height}`;
  if (Math.max(width, height) > GPT_IMAGE_MAX_RATIO * Math.min(width, height)) return "auto";
  const pixels = width * height, tooSmall = pixels < GPT_IMAGE_MIN_PIXELS, tooBig = pixels > GPT_IMAGE_MAX_PIXELS || Math.max(width, height) > GPT_IMAGE_MAX_EDGE;
  const scale = tooSmall ? Math.sqrt(GPT_IMAGE_MIN_PIXELS / pixels) : tooBig ? Math.min(Math.sqrt(GPT_IMAGE_MAX_PIXELS / pixels), GPT_IMAGE_MAX_EDGE / Math.max(width, height)) : 1;
  const snap = (value: number) => Math.max(STEP, (tooSmall ? Math.ceil(value / STEP) : tooBig ? Math.floor(value / STEP) : Math.round(value / STEP)) * STEP);
  const size = `${snap(width * scale)}x${snap(height * scale)}`;
  return gptImageSizeProblem(size) ? "auto" : size;
}

export interface SelectionEditPlan {
  readonly selection: SegmentSelection;
  readonly mode: SegmentEditMode;
  readonly masks: SelectionMasks;
  readonly size: string;
  /** The original, as the base64 PNG that is sent. */
  readonly sourceB64: string;
  /** The edit mask, base64 PNG. Present for every lane (the plan hashes it) but only sent to a lane that takes masks. */
  readonly providerMaskB64: string;
}

let planTail: Promise<unknown> = Promise.resolve();

/**
 * Plans run one at a time, like the blend that follows them: a plan holds full-size buffers (two RGBA masks, the enlarged maps, the
 * PNGs, their base64), so requests that arrive together must not all hold them at once. A request canceled while it waits, or while
 * it is planned, ends as canceled before anything is sent.
 */
export function planSelectionEdit(root: string, selection: SegmentSelection, provider: string, mode: SegmentEditMode,
  excludedFolders: readonly string[], signal?: AbortSignal): Promise<SelectionEditPlan> {
  const run = planTail.then(async () => {
    if (signal?.aborted) throw makeGenerationCanceledError();
    const masks = await buildSelectionMasks(root, selection, { excludedFolders });
    if (signal?.aborted) throw makeGenerationCanceledError();
    return { selection, mode, masks, size: selectionSizeFor(provider, masks.width, masks.height),
      sourceB64: masks.sourcePng.toString("base64"), providerMaskB64: masks.providerMask.toString("base64") };
  });
  planTail = run.catch(() => undefined);
  return run;
}

/** What the plan and the sidecar record about a selection (never pixels): enough to tell two selection edits apart. */
export function selectionRecord(plan: SelectionEditPlan): Record<string, unknown> {
  const { selection, masks, mode } = plan;
  return { source: selection.source, sourceHash: masks.sourceHash, indexes: [...masks.indexes], names: [...masks.names], invert: selection.invert,
    edge: selection.edge, mode, editedFraction: masks.editedFraction, maskSha256: sha256Base64(plan.providerMaskB64) };
}

/** The part of the answer that tells the UI what happened to the selection. */
export function selectionAnswer(plan: SelectionEditPlan, alignment: MaskedEditAlignment | null): SegmentEditAnswer {
  return { mode: plan.mode, indexes: [...plan.masks.indexes], names: [...plan.masks.names], editedFraction: plan.masks.editedFraction,
    width: plan.masks.width, height: plan.masks.height, alignment };
}
