import { DEFAULT_SEGMENT_EDGE, type SegmentEdge } from "../../../shared/segments/selection";

/**
 * What was picked and typed in a partial-edit dialog, kept per picture for as long as the page lives. A dialog closes on Escape, on a stray
 * click on a close button, or when something else happens to the screen; the picks and the instruction come back when it is opened again
 * for the same picture, and go when the edit was saved. Nothing is written to disk.
 */
export interface SegmentEditDraft {
  readonly selected: readonly number[];
  readonly invert: boolean;
  readonly edge: SegmentEdge;
  readonly instruction: string;
}

const drafts = new Map<string, SegmentEditDraft>();

export const readSegmentEditDraft = (filename: string): SegmentEditDraft | undefined => drafts.get(filename);

export function saveSegmentEditDraft(filename: string, draft: SegmentEditDraft): void {
  if (!draft.selected.length && !draft.invert && !draft.instruction.trim() && draft.edge === DEFAULT_SEGMENT_EDGE) drafts.delete(filename);
  else drafts.set(filename, draft);
}

export const clearSegmentEditDraft = (filename: string): void => { drafts.delete(filename); };
