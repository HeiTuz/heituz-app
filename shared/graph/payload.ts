/**
 * Limits and rejection codes for saving a node graph.
 *
 * Until P3 the server clipped ids at 10,000 characters and replaced any node/edge
 * `data` over 100,000 characters with `{}` without telling anyone; that is how a
 * 2.5M-character result vanished from a saved graph. Over-limit input is now rejected
 * with an error that names the field, and nothing is trimmed.
 */
export const GRAPH_FIELD_MAX_CHARS = 10_000;
/**
 * Limit on the JSON text of one node's `data`, 512,000 characters.
 *
 * It has to hold a normal graph: the prompt limit is 32,000 characters
 * (lib/generationInputValidation.ts), and a finished image node carries that prompt
 * three times (`prompt`, `resultExecution.request.prompt` and
 * `resultExecution.result.actualPrompt`, see ui/src/lib/nodeExecutionSnapshot.ts),
 * while JSON escaping (newlines, quotes) can double the length of each copy.
 * 3 x 32,000 x 2 = 192,000 is the worst honest prompt payload; 512,000 leaves room for
 * the rest of the node (options, ids, references) and is still far below what a
 * base64 image costs (a 2.5M-character result stays rejected, which is the point:
 * images belong in files).
 */
export const GRAPH_DATA_MAX_CHARS = 512_000;
export const GRAPH_MAX_NODES = 500;
export const GRAPH_MAX_EDGES = 1_000;

export const GRAPH_SAVE_ERRORS = {
  /** More nodes or edges than a graph may have (counts in {@link GraphTooLargeDetails}). */
  GRAPH_TOO_LARGE: 413,
  GRAPH_PAYLOAD_TOO_LARGE: 413,
  GRAPH_FIELD_TOO_LONG: 422,
  GRAPH_DATA_UNSERIALIZABLE: 422,
  GRAPH_NODE_INVALID: 422,
} as const;
export type GraphSaveErrorCode = keyof typeof GRAPH_SAVE_ERRORS;

export interface GraphRejectionDetails {
  readonly kind: "node" | "edge";
  readonly id: string;
  readonly field: string;
  readonly chars?: number;
  readonly limit?: number;
}

/** `details` of a `GRAPH_TOO_LARGE` answer: what was sent and what is allowed. */
export interface GraphTooLargeDetails {
  readonly nodes: number;
  readonly edges: number;
  readonly maxNodes: number;
  readonly maxEdges: number;
}

export interface GraphRejection {
  readonly code: GraphSaveErrorCode;
  readonly status: number;
  readonly message: string;
  readonly details: GraphRejectionDetails;
}

export function isGraphSaveErrorCode(value: unknown): value is GraphSaveErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(GRAPH_SAVE_ERRORS, value);
}

function reject(code: GraphSaveErrorCode, message: string, details: GraphRejectionDetails): GraphRejection {
  return { code, status: GRAPH_SAVE_ERRORS[code], message, details };
}

/** Ids have always been stored as `String(value)`, so a number is still accepted. */
function checkField(
  kind: "node" | "edge", id: string, field: string, raw: unknown,
): GraphRejection | null {
  const value = typeof raw === "number" ? String(raw) : raw;
  if (typeof value !== "string" || value.length === 0) {
    return reject("GRAPH_NODE_INVALID", `${kind} ${field} must be a non-empty string`, { kind, id, field });
  }
  if (value.length > GRAPH_FIELD_MAX_CHARS) {
    return reject(
      "GRAPH_FIELD_TOO_LONG",
      `${kind} ${field} is ${value.length} characters; the limit is ${GRAPH_FIELD_MAX_CHARS}`,
      { kind, id: id.slice(0, 80), field, chars: value.length, limit: GRAPH_FIELD_MAX_CHARS },
    );
  }
  return null;
}

/** `data` is an object or absent; anything else used to be replaced by `{}` without a word. */
export function checkDataShape(kind: "node" | "edge", id: string, value: unknown): GraphRejection | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "object" && !Array.isArray(value)) return null;
  return reject("GRAPH_NODE_INVALID", `${kind} ${id} data must be an object`, { kind, id: id.slice(0, 80), field: "data" });
}

/** JSON text of a `data` value, or the rejection explaining why it cannot be stored. */
export function serializeGraphData(
  kind: "node" | "edge", id: string, value: unknown,
): { json: string } | { rejection: GraphRejection } {
  let json: string | undefined;
  try {
    json = JSON.stringify(value ?? {});
  } catch {
    json = undefined;
  }
  if (json === undefined) {
    return { rejection: reject("GRAPH_DATA_UNSERIALIZABLE", `${kind} ${id} data cannot be serialized to JSON`, { kind, id, field: "data" }) };
  }
  if (json.length > GRAPH_DATA_MAX_CHARS) {
    return {
      rejection: reject(
        "GRAPH_PAYLOAD_TOO_LARGE",
        `${kind} ${id} data is ${json.length} characters; the limit is ${GRAPH_DATA_MAX_CHARS}`,
        { kind, id, field: "data", chars: json.length, limit: GRAPH_DATA_MAX_CHARS },
      ),
    };
  }
  return { json };
}

export function checkNodeId(id: unknown): GraphRejection | null {
  const label = typeof id === "string" || typeof id === "number" ? String(id).slice(0, 80) : "(invalid)";
  return checkField("node", label, "id", id);
}

export function checkEdgeFields(edge: { id: unknown; source: unknown; target: unknown }): GraphRejection | null {
  const label = typeof edge.id === "string" ? edge.id.slice(0, 80) : "(invalid)";
  return checkField("edge", label, "id", edge.id)
    ?? checkField("edge", label, "source", edge.source)
    ?? checkField("edge", label, "target", edge.target);
}
