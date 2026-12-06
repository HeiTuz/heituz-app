import { referenceFeedsTarget, stylingFeedsStep, type SessionGraph } from "./workflowGraph.js";
import type { AttachedImage } from "./workflowAttach.js";

/**
 * Did the photos reach the plan? A dry run lists, for every step, the inputs it will send with the sha256 of their bytes. A photo
 * attached to an image-load node is delivered to a step when that step lists a `refs` input for each of the stored copy's hashes,
 * or an input that records the stored copy as `shrunkFrom` (the app shrank the photo to fit the reference limit). The check is on
 * the plan the server made, not on the graph the CLI saved, so a node the server read as empty, an element it could not read, or a
 * photo it dropped to fit a limit shows up here before anything is sent.
 */

export interface PlanStepInputLike { readonly port: string; readonly sha256?: string | null | undefined; readonly shrunkFrom?: string | null | undefined }
export interface PlanStepLike { readonly nodeId: string; readonly nodeType: string; readonly inputs?: readonly PlanStepInputLike[] | undefined }

export interface AttachedReferenceRecord {
  /** The template's own node id of the image-load node (what the caller named). */
  readonly node: string;
  /** Its id in the opened session. */
  readonly nodeId: string;
  readonly elementId: string;
  readonly elementName: string;
  readonly images: readonly AttachedImage[];
  /** True when this call made the element (a reused one is never removed by this call). */
  readonly owned: boolean;
}

export interface ReferenceDelivery {
  readonly node: string;
  readonly nodeId: string;
  readonly elementId: string;
  readonly elementName: string;
  readonly images: readonly AttachedImage[];
  /** Image steps the node feeds (it is upstream of them). */
  readonly feedsSteps: number;
  /** Of those, the steps that list every one of the node's stored photos. */
  readonly deliveredSteps: number;
  /** The photos that reached the plan only as a shrunk copy (the app fit them to the reference limit), by their path. */
  readonly resized?: readonly string[] | undefined;
}

export type DeliveryCheck =
  | { readonly ok: true; readonly references: ReferenceDelivery[] }
  | { readonly ok: false; readonly code: "WORKFLOW_REFERENCE_NOT_IN_PLAN"; readonly message: string; readonly references: ReferenceDelivery[] };

const IMAGE_STEP = "image.generate";

/** True when some step's input carries a hash at all: an older server's plans do not, and then no photo can be shown to be in them. */
export const planReportsInputHashes = (steps: readonly PlanStepLike[]): boolean =>
  steps.some((step) => (step.inputs ?? []).some((input) => input.sha256 !== undefined));

export function checkReferenceDelivery(graph: SessionGraph, steps: readonly PlanStepLike[], attached: readonly AttachedReferenceRecord[]): DeliveryCheck {
  const imageSteps = steps.filter((step) => step.nodeType === IMAGE_STEP);
  const references = attached.map((reference): ReferenceDelivery => {
    const fed = imageSteps.filter((step) => reference.elementId === ""
      ? stylingFeedsStep(graph, reference.nodeId, step.nodeId) // a styling record: the engine loads its slots only into steps that read its prompt
      : referenceFeedsTarget(graph, reference.nodeId, [step.nodeId]));
    const refs = (step: PlanStepLike) => (step.inputs ?? []).filter((input) => input.port === "refs");
    /** A stored photo is in a step when the step lists either its stored hash or the hash it was shrunk from. */
    const delivered = fed.filter((step) => {
      const have = refs(step);
      return reference.images.every((image) =>
        have.some((input) => input.sha256 === image.storedSha256 || input.shrunkFrom === image.storedSha256));
    });
    const resized = fed.length === 0 || delivered.length !== fed.length ? [] : reference.images
      .filter((image) => !refs(fed[0]!).some((input) => input.sha256 === image.storedSha256)
        && refs(fed[0]!).some((input) => input.shrunkFrom === image.storedSha256))
      .map((image) => image.path);
    return { ...reference, feedsSteps: fed.length, deliveredSteps: delivered.length, ...(resized.length ? { resized } : {}) };
  });
  const broken = references.filter((reference) => reference.feedsSteps === 0 || reference.deliveredSteps !== reference.feedsSteps);
  if (broken.length === 0) return { ok: true, references };
  const hint = planReportsInputHashes(steps) ? "" : " The app's plan lists no input hashes, so it is older than this command: update HeiTuz.";
  const lines = broken.map((reference) => reference.feedsSteps === 0
    ? `${reference.node}: no image step of the plan reads this node`
    : `${reference.node}: ${reference.deliveredSteps} of ${reference.feedsSteps} image steps list its photos`);
  return { ok: false, code: "WORKFLOW_REFERENCE_NOT_IN_PLAN", references,
    message: `the attached photos are not in the plan (${lines.join("; ")}); nothing was submitted.${hint}` };
}
