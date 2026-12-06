import type { ClassicReason } from "../../lib/basicImageForm";
import type { CreateKey } from "../../i18n/uiCreate";

/**
 * Why "move to workflow" is off, in the user's words (flow brief B.6). Each reason `classicReasonsOf` finds is something the workflow's template does not
 * carry; the first one is the sentence shown, so what to change is named one thing at a time.
 */
const REASON_KEY: Readonly<Record<ClassicReason, CreateKey>> = {
  surface: "workflowBlockedSurface",
  mode: "workflowBlockedMode",
  provider: "workflowBlockedProvider",
  count: "workflowBlockedCount",
  imageLane: "workflowBlockedImageLane",
  insertedPrompts: "workflowBlockedInsertedPrompts",
  storyboard: "workflowBlockedStoryboard",
  elements: "workflowBlockedElements",
  urlReference: "workflowBlockedUrlReference",
};

export function workflowReasonKeyOf(reasons: readonly ClassicReason[]): CreateKey | null {
  const first = reasons[0];
  return first === undefined ? null : REASON_KEY[first];
}
