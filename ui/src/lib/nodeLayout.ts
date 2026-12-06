import type { GraphEdge, GraphNode } from "../store/useAppStore";
import { initialPos } from "./graph";

const NODE_X_GAP = 360;
const NODE_Y_GAP = 320;
// Vertical clearance below the previous column's bottom edge when stacking a new root node.
const NODE_GAP = 40;

// Image nodes render far taller than their declared width once the result body mounts,
// so placement must fall back to these defaults when React Flow has not measured yet.
const DEFAULT_NODE_WIDTH = 320;
const DEFAULT_NODE_HEIGHT = 480;

export function getChildNodes(parentId: string, nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  const childIds = new Set(edges.filter((edge) => edge.source === parentId).map((edge) => edge.target));
  return nodes.filter((node) => childIds.has(node.id));
}

function nodeSize(node: GraphNode): { width: number; height: number } {
  return {
    width: node.measured?.width ?? node.width ?? DEFAULT_NODE_WIDTH,
    height: node.measured?.height ?? node.height ?? DEFAULT_NODE_HEIGHT,
  };
}

export function getNextRootPosition(nodes: GraphNode[]): { x: number; y: number } {
  if (nodes.length === 0) return initialPos(0, 0);
  // The first column starts at initialPos x; anything overlapping it horizontally must be cleared.
  const x0 = initialPos(0, 0).x;
  const columnWidth = DEFAULT_NODE_WIDTH;
  const inColumn = nodes.filter((node) => node.position.x < x0 + columnWidth && node.position.x + nodeSize(node).width > x0);
  if (inColumn.length === 0) return { x: x0, y: initialPos(0, 0).y };
  const bottom = Math.max(...inColumn.map((node) => node.position.y + nodeSize(node).height));
  return { x: x0, y: bottom + NODE_GAP };
}

export function getNextChildPosition(
  parent: GraphNode,
  nodes: GraphNode[],
  edges: GraphEdge[],
): { x: number; y: number } {
  const children = getChildNodes(parent.id, nodes, edges);
  const x = parent.position.x + NODE_X_GAP;
  if (children.length === 0) return { x, y: parent.position.y };
  const maxY = Math.max(...children.map((node) => node.position.y));
  return { x, y: maxY + NODE_Y_GAP };
}
