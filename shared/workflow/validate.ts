import { NODE_TYPE_REGISTRY, isWorkflowNodeType } from "./nodeTypes.js";
import { isSplitNodeType } from "./splitNodes.js";
import { canConnectPortTypes } from "./ports.js";
import { WorkflowSchema, type Workflow, type WorkflowEdge, type WorkflowNode } from "./schema.js";

export const WORKFLOW_ISSUE_CODES = [
  "SCHEMA_INVALID",
  "NODE_ID_DUPLICATE",
  "NODE_TYPE_UNKNOWN",
  "NODE_TYPE_VERSION_UNSUPPORTED",
  "EDGE_NODE_MISSING",
  "EDGE_PORT_UNKNOWN",
  "EDGE_TYPE_MISMATCH",
  "EDGE_SELF_LOOP",
  "PORT_MULTIPLE_EDGES",
  "EDGE_INDEX_INVALID",
  "GRAPH_CYCLE",
  "EXPOSED_KEY_DUPLICATE",
  "EXPOSED_NODE_MISSING",
  "CAPABILITY_LIMIT_EXCEEDED",
] as const;
export type WorkflowIssueCode = (typeof WORKFLOW_ISSUE_CODES)[number];

export interface WorkflowIssue {
  readonly code: WorkflowIssueCode;
  readonly message: string;
  readonly node?: string;
  readonly edge?: number;
}

/** Edges entering one node, with their position in `workflow.edges`. */
export interface InboundEdges {
  readonly port: string;
  readonly edges: ReadonlyArray<{ readonly at: number; readonly edge: WorkflowEdge }>;
}

/**
 * Capability hook. Called once per node of a known type with that node's inbound
 * edges grouped by port; return issues for anything the node's model cannot do
 * (reference counts, unsupported inputs). The validator stays ignorant of lanes
 * and models; `shared/capability` supplies a ready-made hook.
 */
export type CapabilityCheck = (node: WorkflowNode, inbound: readonly InboundEdges[]) => readonly WorkflowIssue[];

export interface ValidateWorkflowOptions {
  readonly capabilityCheck?: CapabilityCheck;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly issues: readonly WorkflowIssue[];
}

function structuralIssues(workflow: Workflow): { issues: WorkflowIssue[]; known: Map<string, WorkflowNode> } {
  const issues: WorkflowIssue[] = [];
  const known = new Map<string, WorkflowNode>();
  for (const node of workflow.nodes) {
    if (known.has(node.id)) {
      issues.push({ code: "NODE_ID_DUPLICATE", message: `duplicate node id ${node.id}`, node: node.id });
      continue;
    }
    known.set(node.id, node);
    if (!isWorkflowNodeType(node.type)) {
      issues.push({ code: "NODE_TYPE_UNKNOWN", message: `unknown node type ${node.type}`, node: node.id });
    } else if (node.typeVersion > NODE_TYPE_REGISTRY[node.type].typeVersion) {
      issues.push({
        code: "NODE_TYPE_VERSION_UNSUPPORTED",
        message: `${node.type} v${node.typeVersion} is newer than the supported v${NODE_TYPE_REGISTRY[node.type].typeVersion}`,
        node: node.id,
      });
    }
  }
  return { issues, known };
}

function edgeIssues(edge: WorkflowEdge, at: number, known: ReadonlyMap<string, WorkflowNode>): WorkflowIssue[] {
  const from = known.get(edge.from.node);
  const to = known.get(edge.to.node);
  if (!from || !to) {
    return [{ code: "EDGE_NODE_MISSING", message: `edge ${at} references a node that does not exist`, edge: at }];
  }
  if (from.id === to.id) return [{ code: "EDGE_SELF_LOOP", message: `edge ${at} connects ${from.id} to itself`, edge: at }];
  if (!isWorkflowNodeType(from.type) || !isWorkflowNodeType(to.type)) return [];
  const output = NODE_TYPE_REGISTRY[from.type].outputs[edge.from.port];
  const input = NODE_TYPE_REGISTRY[to.type].inputs[edge.to.port];
  if (!output || !input) {
    return [{ code: "EDGE_PORT_UNKNOWN", message: `edge ${at} uses a port that ${output ? to.type : from.type} does not have`, edge: at }];
  }
  if (!canConnectPortTypes(output.type, input.type)) {
    return [{ code: "EDGE_TYPE_MISMATCH", message: `edge ${at}: ${output.type} cannot feed ${input.type}`, edge: at }];
  }
  // A pick node takes the `images` list of a split node and nothing else: not a generation batch, not a single image, not an element's refs.
  if (to.type === "image.pick") {
    return isSplitNodeType(from.type) && edge.from.port === "images" ? [] : [{
      code: "CAPABILITY_LIMIT_EXCEEDED", message: "A pick node takes the result list (images) of a layers or segment node.", edge: at,
    }];
  }
  // Any node's `images` list (a generation batch, the layers or segments of a split node) feeds save nodes only.
  if (edge.from.port === "images" && to.type !== "image.save") {
    return [{ code: "CAPABILITY_LIMIT_EXCEEDED", message: "Image batches currently feed save nodes; use the primary image output for another generation or MPW step.", edge: at }];
  }
  return [];
}

function groupInbound(workflow: Workflow): Map<string, Map<string, Array<{ at: number; edge: WorkflowEdge }>>> {
  const byNode = new Map<string, Map<string, Array<{ at: number; edge: WorkflowEdge }>>>();
  workflow.edges.forEach((edge, at) => {
    let ports = byNode.get(edge.to.node);
    if (!ports) byNode.set(edge.to.node, (ports = new Map()));
    const list = ports.get(edge.to.port);
    if (list) list.push({ at, edge });
    else ports.set(edge.to.port, [{ at, edge }]);
  });
  return byNode;
}

function portCardinalityIssues(node: WorkflowNode, port: string, list: ReadonlyArray<{ at: number; edge: WorkflowEdge }>): WorkflowIssue[] {
  if (!isWorkflowNodeType(node.type)) return [];
  const spec = NODE_TYPE_REGISTRY[node.type].inputs[port];
  if (!spec) return [];
  if (!spec.many) {
    return list.length > 1
      ? [{ code: "PORT_MULTIPLE_EDGES", message: `${node.id}.${port} takes one edge, got ${list.length}`, node: node.id }]
      : [];
  }
  const indexes = list.map((entry) => entry.edge.index).sort((a, b) => a - b);
  return indexes.every((value, position) => value === position)
    ? []
    : [{ code: "EDGE_INDEX_INVALID", message: `${node.id}.${port} edge indexes must be 0..${list.length - 1} without gaps`, node: node.id }];
}

/** Kahn's algorithm: true when some node can never be scheduled. */
function hasCycle(workflow: Workflow, known: ReadonlyMap<string, WorkflowNode>): boolean {
  const indegree = new Map<string, number>([...known.keys()].map((id): [string, number] => [id, 0]));
  const children = new Map<string, string[]>();
  for (const edge of workflow.edges) {
    if (!known.has(edge.from.node) || !known.has(edge.to.node)) continue;
    indegree.set(edge.to.node, (indegree.get(edge.to.node) ?? 0) + 1);
    const list = children.get(edge.from.node);
    if (list) list.push(edge.to.node);
    else children.set(edge.from.node, [edge.to.node]);
  }
  const queue = [...indegree].filter(([, count]) => count === 0).map(([id]) => id);
  let visited = 0;
  for (let head = 0; head < queue.length; head += 1) {
    visited += 1;
    for (const next of children.get(queue[head]!) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  return visited < known.size;
}

function exposedIssues(workflow: Workflow, known: ReadonlyMap<string, WorkflowNode>): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const keys = new Set<string>();
  for (const entry of workflow.exposed) {
    if (keys.has(entry.key)) issues.push({ code: "EXPOSED_KEY_DUPLICATE", message: `exposed key ${entry.key} is used twice` });
    keys.add(entry.key);
    if (!known.has(entry.node)) issues.push({ code: "EXPOSED_NODE_MISSING", message: `exposed ${entry.key} points at missing node ${entry.node}`, node: entry.node });
  }
  return issues;
}

/**
 * Validates a workflow document: schema, node types, port existence and type
 * match, one edge per single-input port, no cycles, exposed parameters, and
 * (through the optional hook) capability limits. Never throws on bad input.
 */
export function validateWorkflow(input: unknown, options: ValidateWorkflowOptions = {}): ValidationResult {
  const parsed = WorkflowSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      code: "SCHEMA_INVALID" as const,
      message: `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    }));
    return { ok: false, issues };
  }
  const workflow = parsed.data;
  const { issues, known } = structuralIssues(workflow);
  workflow.edges.forEach((edge, at) => issues.push(...edgeIssues(edge, at, known)));
  const inbound = groupInbound(workflow);
  for (const [nodeId, node] of known) {
    const ports = inbound.get(nodeId) ?? new Map<string, Array<{ at: number; edge: WorkflowEdge }>>();
    for (const [port, list] of ports) issues.push(...portCardinalityIssues(node, port, list));
    if (options.capabilityCheck && isWorkflowNodeType(node.type)) {
      issues.push(...options.capabilityCheck(node, [...ports].map(([port, edges]) => ({ port, edges }))));
    }
  }
  if (!issues.some((issue) => issue.code === "EDGE_NODE_MISSING") && hasCycle(workflow, known)) {
    issues.push({ code: "GRAPH_CYCLE", message: "the graph contains a cycle" });
  }
  issues.push(...exposedIssues(workflow, known));
  return { ok: issues.length === 0, issues };
}
