import {
  GRAPH_MAX_EDGES,
  GRAPH_MAX_NODES,
  isGraphSaveErrorCode,
  type GraphRejectionDetails,
  type GraphTooLargeDetails,
} from "../../../shared/graph/payload";

type Vars = Record<string, string | number>;

/**
 * i18n key and variables for a graph save the server refused, or null for any other failure.
 *
 * Covers the `GRAPH_*` codes of shared/graph/payload.ts (`GRAPH_SAVE_ERRORS`) and the one
 * refusal that has no code of ours: express.json answering a body over the server limit
 * with a bare 413, before the route runs.
 */
export function graphSaveRejectionMessage(err: unknown): { key: string; vars: Vars } | null {
  const { code, status, details } = (err ?? {}) as {
    code?: unknown; status?: unknown; details?: Partial<GraphRejectionDetails & GraphTooLargeDetails>;
  };
  if (isGraphSaveErrorCode(code)) {
    if (code === "GRAPH_TOO_LARGE") {
      return {
        key: "toast.graphSaveTooManyItems",
        vars: {
          nodes: details?.nodes ?? 0, edges: details?.edges ?? 0,
          maxNodes: details?.maxNodes ?? GRAPH_MAX_NODES, maxEdges: details?.maxEdges ?? GRAPH_MAX_EDGES,
        },
      };
    }
    const vars = {
      kind: details?.kind ?? "node",
      id: details?.id ?? "?",
      field: details?.field ?? "data",
      chars: details?.chars ?? 0,
      limit: details?.limit ?? 0,
    };
    if (code === "GRAPH_PAYLOAD_TOO_LARGE") return { key: "toast.graphSaveTooLarge", vars };
    if (code === "GRAPH_FIELD_TOO_LONG") return { key: "toast.graphSaveFieldTooLong", vars };
    return { key: "toast.graphSaveRejected", vars };
  }
  if (status === 413) return { key: "toast.graphSaveBodyTooLarge", vars: {} };
  return null;
}

const KIND_KEYS: Record<string, string> = { node: "toast.graphSaveKindNode", edge: "toast.graphSaveKindEdge" };
const FIELD_KEYS: Record<string, string> = {
  id: "toast.graphSaveFieldId", source: "toast.graphSaveFieldSource",
  target: "toast.graphSaveFieldTarget", data: "toast.graphSaveFieldData",
};

/**
 * Toast text for a refused graph save, or null when the failure is not one. `kind` and
 * `field` are internal words (`node`, `source`); they are translated here so no locale
 * shows them raw.
 */
export function graphSaveToastText(
  err: unknown,
  translate: (key: string, vars?: Vars) => string,
): string | null {
  const rejection = graphSaveRejectionMessage(err);
  if (!rejection) return null;
  const vars: Vars = { ...rejection.vars };
  if (typeof vars.kind === "string" && KIND_KEYS[vars.kind]) vars.kind = translate(KIND_KEYS[vars.kind]!);
  if (typeof vars.field === "string" && FIELD_KEYS[vars.field]) vars.field = translate(FIELD_KEYS[vars.field]!);
  return translate(rejection.key, vars);
}
