import { previewScope } from "./dirtyPreview";
import { getImageParentEdges } from "./nodeGraph";
import { isDerivedImageNode, isPickNode, isSplitNode } from "./splitNodeKind";
import { isVideoNode } from "./videoNodeKind";
import { promptNodeKind } from "./workflowPrompt";
import type { GraphEdge, GraphNode } from "../store/storeTypes";

/**
 * A split node shows no result until it was run and a file was picked; a pick node shows none until the choice it holds is the one its split
 * node's result still has (`serverNodeId` is the shown file's stem, set by the derivation of both: lib/pickNode.ts for a pick node).
 */
export const splitHasNoResult = (node: GraphNode): boolean => isDerivedImageNode(node) && !node.data.serverNodeId;

/** A prompt writer that is switched off writes nothing, so the images wired into it are shown to no one (the engine's `mpwEnabledOf`). */
const writerIsOff = (node: GraphNode): boolean => promptNodeKind(node) === "mpw" && node.data.mpwEnabled === false && !node.data.authModelNode;

/**
 * The run targets that cannot be planned because something they read is a split node (or a pick node) with no result: the image edge into the
 * target, into a node it is run after, or into a prompt writer in front of either (a writer is shown the images wired into it).
 * The engine refuses the whole plan for one such node (`NODE_PARENT_IMAGE_REQUIRED`, `MPW_INVALID_REFERENCE`), so a batch asks this
 * first, leaves these targets out and says so; the others still run. Pure: the scope of a target is the one the dry run looks at.
 */
export function splitBlockedTargets(nodes: GraphNode[], edges: GraphEdge[], targets: readonly string[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const waiting = new Set(nodes.filter(splitHasNoResult).map((node) => node.id));
  if (waiting.size === 0) return [];
  const intoWaiting = new Set(getImageParentEdges(nodes, edges)
    .filter((edge) => waiting.has(edge.source) && !writerIsOff(byId.get(edge.target)!))
    .map((edge) => edge.target));
  return targets.filter((target) => previewScope(nodes, edges, target).some((id) => intoWaiting.has(id)));
}

/** How many of the chosen nodes a batch leaves out because they are not image runs: a video node, a split node and a pick node each have their own way (button, button, a click on a result). */
export interface OwnRunSkips { video: number; split: number; pick: number }

export function ownRunSkips(chosen: readonly GraphNode[]): OwnRunSkips {
  return { video: chosen.filter(isVideoNode).length, split: chosen.filter(isSplitNode).length, pick: chosen.filter(isPickNode).length };
}

/** What is told about the nodes a batch left out: a count when other nodes still run (or a mix), and the one kind's own refusal when that kind is all there was. */
export type OwnRunNotice = { kind: "skipped"; count: number } | { kind: "onlyVideo" } | { kind: "onlySplit" } | { kind: "onlyPick" };

/**
 * What the user is told about those nodes. Nothing is said when none were left out. When another node still runs, the count says how many were not part of it (a batch
 * that ran fewer nodes than were chosen must never look as if it ran them all). When nothing is left to run, the one kind that was chosen says why (the same words the
 * single-node refusals use), and a mix says the count.
 */
export function ownRunNotice(skips: OwnRunSkips, anythingRuns: boolean): OwnRunNotice | null {
  const total = skips.video + skips.split + skips.pick;
  if (total === 0) return null;
  if (anythingRuns) return { kind: "skipped", count: total };
  if (skips.video === total) return { kind: "onlyVideo" };
  if (skips.split === total) return { kind: "onlySplit" };
  if (skips.pick === total) return { kind: "onlyPick" };
  return { kind: "skipped", count: total };
}
