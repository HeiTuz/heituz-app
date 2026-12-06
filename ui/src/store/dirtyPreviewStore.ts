import { create } from "zustand";
import type { DirtyMarks } from "../lib/dirtyPreview";

/**
 * The "changed" marks of the canvas: node id -> what the last dry run said. Kept apart from the requests in storeDirtyPreview.ts so
 * a node that only wears its mark does not pull in the request code.
 */
export interface DirtyPreviewState {
  /** The session the marks were made for; marks of another session are never shown. */
  readonly sessionId: string | null;
  readonly marks: DirtyMarks;
}

export const useDirtyPreviewStore = create<DirtyPreviewState>(() => ({ sessionId: null, marks: {} }));
