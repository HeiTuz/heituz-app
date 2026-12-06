import { create } from "zustand";
import type { GenerateItem } from "../types";
import { newClientNodeId, type ClientNodeId } from "../lib/graph";
import { subscriptionNodeData } from "../lib/subscriptionNodeData";
import { getNextRootPosition } from "../lib/nodeLayout";
import type { GraphNode, StoreSet, StoreGet } from "./storeTypes";

/**
 * Where the workflow canvas looks (plan v2 M10, D.4): a node that was just added is selected and brought to the middle of what the chrome
 * leaves visible, and a node whose run ended (or failed) is brought into view unless the person has just moved the canvas themselves.
 * The state is its own small store, read by the canvas through `useNodeFocusFollow`; the app store holds none of it.
 *
 * Pure parts (`shouldFollow`, `centeredViewport`, `selectOnly`) take the clock and the sizes as arguments, so they are tested without a page.
 */

export type NodeFocusReason = "added" | "done" | "error";
export interface NodeFocusRequest {
  readonly clientId: string;
  readonly reason: NodeFocusReason;
  /** Makes two requests for the same node different requests. */
  readonly seq: number;
  /** When it was asked (ms), so a request nobody was there to take is not taken minutes later. */
  readonly at: number;
}

export interface NodeFocusState {
  request: NodeFocusRequest | null;
  /** When the person last moved the canvas by hand (the end of their drag, wheel or pinch), or null. */
  lastPanAt: number | null;
  /** The person is moving the canvas right now. */
  panning: boolean;
  ask(clientId: string, reason: NodeFocusReason, now?: number): void;
  /** Takes the request away (the canvas has handled it). A newer one is left. */
  take(seq: number): void;
  panStart(): void;
  panEnd(now: number): void;
}

let sequence = 0;

export const useNodeFocus = create<NodeFocusState>((set, get) => ({
  request: null,
  lastPanAt: null,
  panning: false,
  ask: (clientId, reason, now = Date.now()) => set({ request: { clientId, reason, seq: (sequence += 1), at: now } }),
  take: (seq) => { if (get().request?.seq === seq) set({ request: null }); },
  panStart: () => set({ panning: true }),
  panEnd: (now) => set({ panning: false, lastPanAt: now }),
}));

/** Asks the canvas to bring a node into view. Without a canvas to take it, it lapses (`REQUEST_LIFE_MS`). */
export function requestNodeFocus(clientId: string, reason: NodeFocusReason): void {
  useNodeFocus.getState().ask(clientId, reason);
}

/** A request older than this was made while no canvas was there to take it. */
export const REQUEST_LIFE_MS = 10_000;
/** A run that ends within this long after the person moved the canvas does not move it back. */
export const FOLLOW_AFTER_PAN_MS = 4_000;

/**
 * Whether the canvas may move for a request. The person asked for an added node, so it always moves. A node whose run ended is followed
 * only when the person is not moving the canvas and has not just done so: pulling the view away from where they are looking is worse
 * than not showing the result.
 */
export function shouldFollow(reason: NodeFocusReason, seen: { readonly now: number; readonly lastPanAt: number | null; readonly panning: boolean }, windowMs = FOLLOW_AFTER_PAN_MS): boolean {
  if (reason === "added") return true;
  if (seen.panning) return false;
  return seen.lastPanAt === null || seen.now - seen.lastPanAt >= windowMs;
}

export interface FocusViewport { readonly x: number; readonly y: number; readonly zoom: number }
export interface FocusFrame {
  /** The canvas box. */
  readonly width: number;
  readonly height: number;
  /** What the chrome covers on each side (the sidebar, the run bar, the controls): the node is centred in what is left. */
  readonly clear: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

/** The viewport that puts a node in the middle of the visible part of the canvas, at least at `floor` zoom; a node taller or wider than that part starts at its top-left instead. */
export function centeredViewport(node: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }, zoomNow: number, frame: FocusFrame, floor: number): FocusViewport {
  const zoom = Math.max(zoomNow, floor);
  const visibleW = Math.max(0, frame.width - frame.clear.left - frame.clear.right);
  const visibleH = Math.max(0, frame.height - frame.clear.top - frame.clear.bottom);
  const wide = node.width * zoom > visibleW, tall = node.height * zoom > visibleH;
  const margin = 16;
  return {
    zoom,
    x: wide ? frame.clear.left + margin - node.x * zoom : frame.clear.left + visibleW / 2 - (node.x + node.width / 2) * zoom,
    y: tall ? frame.clear.top + margin - node.y * zoom : frame.clear.top + visibleH / 2 - (node.y + node.height / 2) * zoom,
  };
}

/** The nodes with only `id` selected (the nodes that already are as asked are the same objects). */
export function selectOnly(nodes: readonly GraphNode[], id: string): GraphNode[] {
  return nodes.map((node) => (Boolean(node.selected) === (node.id === id) ? node : { ...node, selected: node.id === id }));
}

/** The root nodes the workflow screen adds from outside the graph: the toolbar's +, a blank workflow, a result opened as a node. The new node is selected and asked to be shown. */

export function addRootNodeImpl(set: StoreSet, get: StoreGet): ClientNodeId {
  const clientId = newClientNodeId();
  get().recordGraphHistory("add-root");
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position: getNextRootPosition(get().graphNodes),
    data: {
      clientId,
      serverNodeId: null,
      parentServerNodeId: null,
      prompt: "",
      imageUrl: null,
      status: "empty",
      pendingRequestId: null,
      pendingPhase: null,
      ...subscriptionNodeData(get()),
    },
  };
  set({ graphNodes: [...selectOnly(get().graphNodes, clientId), { ...node, selected: true }] });
  get().scheduleGraphSave();
  requestNodeFocus(clientId, "added");
  return clientId;
}

export function createRootNodeFromHistoryItemImpl(
  item: GenerateItem,
  set: StoreSet,
  get: StoreGet,
): ClientNodeId {
  const clientId = newClientNodeId();
  get().recordGraphHistory("add-root-from-history");
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position: getNextRootPosition(get().graphNodes),
    data: {
      clientId,
      serverNodeId: item.nodeId ?? null,
      parentServerNodeId: null,
      prompt: item.userPrompt ?? item.composerPrompt ?? item.prompt ?? "",
      imageUrl: item.url || item.image,
      status: "ready",
      pendingRequestId: null,
      pendingPhase: null,
      model: item.model ?? null,
      provider: item.provider ?? undefined,
      size: item.size ?? null,
      elapsed: item.elapsed ?? undefined,
      video: item.video ?? null,
    },
  };
  set({
    uiMode: "node",
    graphNodes: [...selectOnly(get().graphNodes, clientId), { ...node, selected: true }],
  });
  get().scheduleGraphSave();
  requestNodeFocus(clientId, "added");
  return clientId;
}
