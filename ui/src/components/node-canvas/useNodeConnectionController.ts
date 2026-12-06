import { useCallback, useState } from "react";
import type { Connection, OnConnectEnd } from "@xyflow/react";
import { canConnectPorts, stylingVideoLink, type CompatibilityResult, type PortDescriptor } from "../../lib/nodeCompatibility";
import { isValidFlowConnection, normalizeFlowConnection, type FlowConnectionLike } from "../../lib/nodeConnectionValidation";
import { resolveNodePort } from "../../lib/nodePortCatalog";
import { nodeMaxImageInputs } from "../../lib/imageInputSlots";
import { buildPaletteInsertion, commitGraphSnapshot } from "../../lib/nodeStudioGraph";
import { recordRecentCommandType } from "../../lib/nodeRecentCommands";
import { useAppStore, type GraphEdge, type GraphNode } from "../../store/useAppStore";
import { visiblePointOfCanvas } from "../../lib/toolbarClamp";
import type { NodeCommandDescriptor } from "./NodeCommandPalette";

export type PaletteState = {
  anchor: { clientX: number; clientY: number };
  sourcePort?: PortDescriptor;
} | null;

type SurfaceReason = NonNullable<CompatibilityResult["reason"]> | "UNKNOWN_PORT";

type Options = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  connectNodes(source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null): void;
  screenToFlowPosition(point: { x: number; y: number }): { x: number; y: number };
  surfaceReason(reason: SurfaceReason): void;
  restoreFocus(): void;
};

function clientPoint(event: MouseEvent | TouchEvent): { clientX: number; clientY: number } {
  return "changedTouches" in event
    ? { clientX: event.changedTouches[0].clientX, clientY: event.changedTouches[0].clientY }
    : { clientX: event.clientX, clientY: event.clientY };
}

/** How many image input slots the target node's model takes, read from the live store so a drop lands on the right one. */
function maxInputsOf(targetId: string): number {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === targetId);
  return node ? nodeMaxImageInputs(state, node.data) : 1;
}

function invalidDropReason(
  state: Parameters<OnConnectEnd>[1],
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): SurfaceReason {
  if (!state.fromNode || !state.fromHandle || !state.toNode || !state.toHandle) return "UNKNOWN_PORT";
  const forward = state.fromHandle.type === "source";
  const raw = {
    source: forward ? state.fromNode.id : state.toNode.id,
    target: forward ? state.toNode.id : state.fromNode.id,
    sourceHandle: forward ? state.fromHandle.id : state.toHandle.id,
    targetHandle: forward ? state.toHandle.id : state.fromHandle.id,
  };
  const connection = normalizeFlowConnection(raw, nodes, edges, maxInputsOf);
  const sourceNode = nodes.find((node) => node.id === connection.source);
  const targetNode = nodes.find((node) => node.id === connection.target);
  const source = sourceNode ? resolveNodePort(sourceNode, connection.sourceHandle, "output") : null;
  const target = targetNode ? resolveNodePort(targetNode, connection.targetHandle, "input") : null;
  if (!source || !target) return "UNKNOWN_PORT";
  const verdict = canConnectPorts(source, target, { nodes, edges });
  return verdict.allowed ? "UNKNOWN_PORT" : verdict.reason ?? "UNKNOWN_PORT";
}

export function useNodeConnectionController(options: Options) {
  const [palette, setPalette] = useState<PaletteState>(null);
  const isValidConnection = useCallback(
    (connection: FlowConnectionLike) => isValidFlowConnection(connection, options.nodes, options.edges, maxInputsOf),
    [options],
  );
  const onConnect = useCallback((rawConnection: Connection) => {
    const connection = normalizeFlowConnection(rawConnection, options.nodes, options.edges, maxInputsOf);
    const sourceNode = options.nodes.find((node) => node.id === connection.source);
    const targetNode = options.nodes.find((node) => node.id === connection.target);
    const source = sourceNode ? resolveNodePort(sourceNode, connection.sourceHandle, "output") : null;
    const target = targetNode ? resolveNodePort(targetNode, connection.targetHandle, "input") : null;
    if (!source || !target) { options.surfaceReason("UNKNOWN_PORT"); return; }
    const verdict = canConnectPorts(source, target, { nodes: options.nodes, edges: options.edges });
    if (!verdict.allowed) {
      if (verdict.reason) options.surfaceReason(verdict.reason);
      else options.surfaceReason("UNKNOWN_PORT");
      return;
    }
    options.connectNodes(connection.source, connection.target, connection.sourceHandle, connection.targetHandle);
  }, [options]);
  const onConnectEnd: OnConnectEnd = useCallback((event, state) => {
    const endedOnHandle = state.isValid || state.toNode || state.toHandle;
    if (state.isValid) return;
    if (endedOnHandle) {
      options.surfaceReason(invalidDropReason(state, options.nodes, options.edges));
      return;
    }
    const node = state.fromNode ? options.nodes.find((item) => item.id === state.fromNode?.id) : null;
    const sourcePort = node ? resolveNodePort(node, state.fromHandle?.id, "output") : null;
    if (!sourcePort) { options.surfaceReason("UNKNOWN_PORT"); return; }
    // The point is where the list opens and where the node it makes lands: a drop under the right panel or behind the review bar is moved to where both can be seen.
    const dropped = clientPoint(event);
    const seen = visiblePointOfCanvas({ x: dropped.clientX, y: dropped.clientY });
    setPalette({ anchor: { clientX: seen.x, clientY: seen.y }, sourcePort });
  }, [options]);
  const insertCommand = useCallback((command: NodeCommandDescriptor) => {
    if (!palette) return;
    const position = options.screenToFlowPosition({ x: palette.anchor.clientX, y: palette.anchor.clientY });
    const next = buildPaletteInsertion({ graph: { nodes: options.nodes, edges: options.edges }, position, sourcePort: palette.sourcePort, commandType: command.type });
    const made = next.nodes.at(-1);
    const from = palette.sourcePort;
    if (from?.type === "prompt" && made && stylingVideoLink({ nodes: next.nodes, edges: options.edges }, from.nodeId, made.id)) { options.surfaceReason("STYLING_VIDEO"); return; }
    if (!commitGraphSnapshot({ ...next, reason: "palette" })) { options.surfaceReason("UNKNOWN_PORT"); return; }
    recordRecentCommandType(command.type);
    setPalette(null); options.restoreFocus();
  }, [options, palette]);
  return { palette, setPalette, onConnect, onConnectEnd, insertCommand, isValidConnection };
}
