import { newNodeId } from "../../nodeStore.js";
import { RequestBuildError } from "../request/references.js";
import type { Draft, Scope } from "./scope.js";

/**
 * One image node, n images: the node becomes n independent single-image steps (the way a classic generate of n images is n
 * steps), each its own provider call, attempt and result. Nothing is sent as one n-image request, so a failed, canceled or
 * unknown image leaves the others as they are and nothing is resent for it. Every copy has the same wish (same hashes); the
 * first keeps the node's key, the rest are <node>, NUL, <k>.
 */
export const VARIANT_SEP = "\u0000";

/** The key of copy `copy` of a step: the first copy keeps the step's own key. */
export const copyKey = (key: string, copy: number): string => (copy === 1 ? key : `${key}${VARIANT_SEP}${copy}`);

/** A copy is a step whose key is not its node's id. A node id may contain any character, so the key is never parsed. */
export const isVariantCopy = (step: { readonly key: string; readonly nodeId: string }): boolean => step.key !== step.nodeId;

/** The node's `n`: absent is 1; anything else must be an integer from 1 to the number of images a request may make. */
export function variantCountOf(raw: unknown, limit: number, nodeId: string): number {
  if (raw === undefined || raw === null) return 1;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > limit) {
    throw new RequestBuildError(400, "NODE_COUNT_INVALID", `n은 1에서 ${limit} 사이의 정수여야 합니다.`, nodeId);
  }
  return raw;
}

/** The step of a node asked for `count` images, as `count` steps. A step that takes an earlier result stays one. */
export function expandVariants(scope: Pick<Scope, "pending">, draft: Draft, count: number): Draft[] {
  if (count < 2 || draft.disposition !== "run") return [draft];
  const copies: Draft[] = [draft];
  for (let k = 2; k <= count; k += 1) {
    const outputNodeId = newNodeId();
    scope.pending.set(outputNodeId, draft.inputHash);
    copies.push({ ...draft, key: `${draft.key}${VARIANT_SEP}${k}`, outputNodeId });
  }
  return copies;
}
