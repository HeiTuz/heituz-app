/**
 * Node `data` keys that describe one run (ids of produced results, pending request
 * state, error text) rather than what the node is. A reusable workflow, a template
 * and an exported `imggen2.workflow/1` document carry inputs, never these.
 */
export const RUNTIME_DATA_FIELDS: ReadonlySet<string> = new Set([
  "clientId", "serverNodeId", "parentServerNodeId", "extraParentServerNodeIds", "pendingRequestId",
  "recoveryRequestId", "pendingPhase", "pendingStartedAt", "partialImageUrl", "imageUrl",
  "kieTaskId", "kieTaskState", "workflowPhase", "workflowOutput", "workflowOutputs", "workflowOrigin", "workflowError", "error", "errorInfo",
  "elapsed", "webSearchCalls", "video", "videoContinuity", "pendingExecution", "resultExecution",
  "imagePixels", "batchImages", "batchTotal",
  "batchCells", "batchRetry", "runSubmission", "falJob",
  // The result list of a split node (layers or segments), its request id and its pick: one run's output, never an input.
  "split",
  // The file a pick node really chose and the upstream request it was chosen under: a run fact (its `pickIndex` is the parameter).
  "pickBinding",
]);

/**
 * Node `data` keys that only change how a node is drawn (a save node shown large, how many image input slots a generate node
 * draws). They are saved with the graph and kept by templates and copies, but they are not parameters: no workflow hash, plan
 * or dirty check reads them. Only the images really connected reach a plan.
 */
export const VIEW_DATA_FIELDS: ReadonlySet<string> = new Set(["wide", "inputCount", "outputCollapsed"]);
