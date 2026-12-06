import { isPickCanvasNode } from "../../../shared/workflow/pickNode";
import { splitNodeTypeOfCanvasNode } from "../../../shared/workflow/splitNodes";
import { isVideoNode } from "./videoNodeKind";

type NodeShape = { type?: string; data?: Record<string, unknown> } | undefined;

/** A split node (layers or segment): app-only, never a step of the image run engine, with its own request path and its own button. */
export const isSplitNode = (node: NodeShape): boolean => node !== undefined && splitNodeTypeOfCanvasNode(node) !== null;

/** A pick node: app-only too, it hands on one file of a split node's result and makes nothing (shared/workflow/pickNode.ts). */
export const isPickNode = (node: NodeShape): boolean => node !== undefined && isPickCanvasNode(node);

/** A node whose image is derived from a split node's result and never made by a run: a split node, or a pick node. */
export const isDerivedImageNode = (node: NodeShape): boolean => isSplitNode(node) || isPickNode(node);

/**
 * A node that is not made by the image run engine: a video node (its own button), a split node (its own button) or a pick node (no button: it
 * is chosen on the node). Every place that decides "is this a generation node" (the run plan, the changed marks, the batch targets, the
 * confirmation, recovery) asks this one function, so a node kind cannot be a generation node to one of them and not to another.
 */
export const isDirectRunNode = (node: NodeShape): boolean => isVideoNode(node) || isDerivedImageNode(node);
