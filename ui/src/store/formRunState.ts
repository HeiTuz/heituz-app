import { create } from "zustand";
import type { RunView } from "../lib/api-runs";
import type { ReviewSubject } from "../lib/reviewHold";
import type { TemplateHold } from "../lib/templateHolds";

/**
 * What the create form's template runs leave on screen. Kept apart from the actions in storeFormRun.ts so a component that only
 * reads it (the hold rows, the rail's count) does not pull in the request code.
 */
export interface FormRunState {
  /** Bindings key -> request id, while a form run with those values is being planned, confirmed or followed. */
  readonly active: Readonly<Record<string, string>>;
  /** The form's requests whose outcome is in doubt, as the ledger's runs say. */
  readonly templateHolds: readonly TemplateHold[];
  /** Attempts the user asked to look at again; the row says so while the look is under way. */
  readonly checking: readonly string[];
  /** The hash of the plan the form was last shown (12 characters), for development builds. */
  readonly lastPlanHash: string | null;
  /** The form run being followed, or the last one this window followed to its end: what the step bar reads. */
  readonly run: RunView | null;
  /** The runs that wait for the user's answer to a review step, as the ledger lists them (the sheet and the rail count them). */
  readonly reviews: readonly ReviewSubject[];
  /** Review steps (`runId:stepId`) whose question is open or whose answer is on its way: their buttons are off. */
  readonly responding: readonly string[];
}

export const useFormRunStore = create<FormRunState>(() => ({ active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null, reviews: [], responding: [] }));
