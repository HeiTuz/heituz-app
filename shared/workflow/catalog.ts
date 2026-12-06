import { GRAPH_DATA_MAX_CHARS, GRAPH_FIELD_MAX_CHARS, GRAPH_MAX_EDGES, GRAPH_MAX_NODES } from "../graph/payload.js";
import { NODE_TYPE_REGISTRY, WORKFLOW_NODE_TYPES, type WorkflowNodeType } from "./nodeTypes.js";
import { NODE_PARAM_SPECS } from "./parameters.js";
import { PORT_TYPES } from "./ports.js";
import { WORKFLOW_SCHEMA_ID } from "./schema.js";

export type NodeExecution = "input" | "image-run" | "video-step" | "app-only" | "sink";

const EXECUTION: Readonly<Record<WorkflowNodeType, NodeExecution>> = {
  "text.input": "input",
  "element.reference": "input",
  "mpw.enhance": "image-run",
  "image.generate": "image-run",
  "video.generate": "video-step",
  "video.fal": "app-only",
  "image.save": "sink",
  "text.save": "sink",
  "image.layers": "app-only",
  "image.segment": "app-only",
  "image.pick": "app-only",
};

/** One line per node type: when to use it, and for an app-only node what to use from an agent instead. */
const SUMMARY: Readonly<Record<WorkflowNodeType, string>> = {
  "text.input": "Holds a prompt text. Use it as the prompt source for a generate, MPW or video node.",
  "mpw.enhance": "Rewrites a prompt with the MPW prompt writer (optionally shown reference images) before generation. Skip it for a prompt that is already final.",
  "element.reference": "Supplies reference images (and notes) from the library: use it to generate from a person's or product's photos.",
  "image.generate": "Generates N images from a prompt, an optional source image to edit and reference images. The main step of every image graph.",
  "video.generate": "Makes one Grok video clip from a prompt and 0 to 14 images (a first frame or references). Runs after the image steps via heituz_workflow_video, not in the image run.",
  "video.fal": "Retired: only nodes saved by an earlier app version are read. Do not create or run one; use video.generate (Grok) for video.",
  "image.save": "Collects result images for export (also takes a whole batch). Makes no request and costs nothing.",
  "text.save": "Shows and saves the text an upstream text or MPW node produced. Makes no request and costs nothing.",
  "image.layers": "Retired: only nodes saved by an earlier app version are read. Do not create or run one.",
  "image.segment": "App only: cuts out segments of an image. No CLI or MCP equivalent; do the step in the app.",
  "image.pick": "App only: hands on one image of a layers or segment result, chosen in the app. No CLI or MCP equivalent.",
};

/** What `validate` rejects, each with the issue code it reports; ids are stable, the one-line texts are prose. */
const RULES = [
  { id: "ports-exist", code: "EDGE_PORT_UNKNOWN", summary: "An edge may only use ports the node type has (see inputs and outputs of each type)." },
  { id: "port-types-match", code: "EDGE_TYPE_MISMATCH", summary: "An output feeds an input of the same type; one image may feed an image[] port, a list never feeds a single image port." },
  { id: "one-edge-per-single-port", code: "PORT_MULTIPLE_EDGES", summary: "A port that is not a list (many:false) takes exactly one edge." },
  { id: "list-port-indexes", code: "EDGE_INDEX_INVALID", summary: "Edges into a list port (many:true) carry index 0, 1, 2... in order with no gap." },
  { id: "batch-feeds-save-only", code: "CAPABILITY_LIMIT_EXCEEDED", summary: "An images list output (a generation batch, layers or segments) can only feed image.save; use the single image output for another step." },
  { id: "pick-takes-split-list", code: "CAPABILITY_LIMIT_EXCEEDED", summary: "image.pick only takes the images list of image.layers or image.segment." },
  { id: "video-image-combos", code: "CAPABILITY_LIMIT_EXCEEDED", summary: "video.generate: a first-frame video takes one image, references go up to 14, and 1080p cannot be combined with reference images." },
  { id: "no-cycles", code: "GRAPH_CYCLE", summary: "The graph must be acyclic." },
  { id: "unique-node-ids", code: "NODE_ID_DUPLICATE", summary: "Every node id is used once." },
  { id: "edges-name-real-nodes", code: "EDGE_NODE_MISSING", summary: "Every edge connects two nodes that exist." },
  { id: "known-params-only", code: "PARAM_UNKNOWN", summary: "params may only use keys listed for the node type; a typo is refused, not ignored." },
  { id: "param-values-in-range", code: "PARAM_INVALID", summary: "Parameter values must match the listed type, enum and range." },
  { id: "required-params", code: "PARAM_REQUIRED", summary: "Parameters marked required (for example falModel of video.fal) must be present." },
  { id: "graph-size", code: "GRAPH_TOO_LARGE", summary: "A graph has at most the nodes and edges named in limits." },
] as const;

const node = (id: string, type: string, params: Record<string, unknown>, x: number) => ({ id, type, typeVersion: 1, params, ui: { x, y: 0 } });
const edge = (from: string, output: string, to: string, input: string, index = 0) => ({ from: { node: from, port: output }, to: { node: to, port: input }, index });
const doc = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[]) => ({ schema: WORKFLOW_SCHEMA_ID, nodes, edges, exposed: [] });
const draft = (quality: string) => ({ promptMode: "direct", requestOptions: { quality } });

/** Starting points that pass validation as written: copy one, change the prompts and paths. */
const EXAMPLES = [
  {
    id: "images-from-reference", title: "N images from reference photos",
    note: "referencePaths are library-relative file names (png/jpg/webp, 1 to 6). The generate node's n is the number of images; the save node collects them.",
    workflow: doc([
      node("ref", "element.reference", { referencePaths: ["reference.png"] }, 0),
      node("prompt", "text.input", { prompt: "the person from the reference photo, studio portrait" }, 0),
      node("gen", "image.generate", { provider: "oauth", n: 4, workflowDraft: draft("medium") }, 300),
      node("save", "image.save", { label: "images" }, 600),
    ], [edge("prompt", "text", "gen", "prompt"), edge("ref", "refs", "gen", "refs"), edge("gen", "images", "save", "images")]),
  },
  {
    id: "prompt-generate-save", title: "Prompt, generate, save",
    note: "The smallest image graph. Put an mpw.enhance node between the text and the generate node to have the prompt rewritten first.",
    workflow: doc([
      node("prompt", "text.input", { prompt: "a lighthouse on a cliff at dusk" }, 0),
      node("gen", "image.generate", { provider: "oauth", n: 1, workflowDraft: draft("low") }, 300),
      node("save", "image.save", { label: "result" }, 600),
    ], [edge("prompt", "text", "gen", "prompt"), edge("gen", "images", "save", "images")]),
  },
  {
    id: "generate-then-grok-video", title: "Generate an image, then animate it with Grok",
    note: "Plan and run the image step first; the video node then runs with heituz_workflow_video (runId = the image run's requestId). The image is the first frame.",
    workflow: doc([
      node("prompt", "text.input", { prompt: "a fox in fresh snow, soft morning light" }, 0),
      node("gen", "image.generate", { provider: "oauth", n: 1, workflowDraft: draft("medium") }, 300),
      node("video", "video.generate", { prompt: "the fox turns its head and trots away", videoImageRole: "start", videoDuration: 5 }, 600),
    ], [edge("prompt", "text", "gen", "prompt"), edge("gen", "image", "video", "refs")]),
  },
] as const;

/** Agent authoring contract; execution describes the first CLI/MCP scope, not provider availability. */
export function nodeCatalog() {
  return {
    schema: WORKFLOW_SCHEMA_ID,
    types: WORKFLOW_NODE_TYPES.map((type) => {
      const { typeVersion, inputs, outputs } = NODE_TYPE_REGISTRY[type];
      return { type, typeVersion, summary: SUMMARY[type], inputs, outputs, params: NODE_PARAM_SPECS[type], execution: EXECUTION[type] };
    }),
    rules: RULES,
    examples: EXAMPLES,
    portTypes: PORT_TYPES,
    limits: {
      maxNodes: GRAPH_MAX_NODES, maxEdges: GRAPH_MAX_EDGES,
      fieldMaxChars: GRAPH_FIELD_MAX_CHARS, dataMaxChars: GRAPH_DATA_MAX_CHARS,
    },
  };
}
