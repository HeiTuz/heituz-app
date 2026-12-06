import { GRAPH_MAX_EDGES, GRAPH_MAX_NODES } from "../graph/payload.js";
import { MPW_ENGINES } from "../run/settings.js";
import { FAL_VIDEO_DEFAULT_DURATION, FAL_VIDEO_DEFAULT_RESOLUTION, FAL_VIDEO_MODELS, FAL_VIDEO_RESOLUTIONS, FAL_VIDEO_SPECS } from "../video/falVideo.js";
import { CHARACTER_SHEET_DEFAULTS, CHARACTER_SHEET_FIELDS, CHARACTER_SHEET_FIELD_MAX } from "./characterSheet.js";
import { falVideoNodeCheck } from "./falVideoNode.js";
import { isWorkflowNodeType, type WorkflowNodeType } from "./nodeTypes.js";
import { referencePathsOf } from "./referencePaths.js";
import { STYLING_FREE_TEXT_MAX, STYLING_GROUP_FIELDS, STYLING_SLOTS, stylingChoicesOf } from "./styling.js";
import { LAYERS_DEFAULT_MAX_IMAGES, LAYERS_DEFAULT_SIZE, LAYERS_DEFAULT_TEXT_RECOGNITION, LAYERS_MAX_IMAGES_MAX, LAYERS_MAX_IMAGES_MIN, LAYERS_PROMPT_MAX, LAYERS_SIZES, layersPromptProblem } from "./splitNodes.js";
import { WorkflowSchema } from "./schema.js";
import { WORKFLOW_ISSUE_CODES, validateWorkflow } from "./validate.js";
import { VIDEO_ASPECT_RATIOS, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_IMAGE_ROLES, VIDEO_NODE_DEFAULTS, VIDEO_RESOLUTIONS, videoNodeCheck } from "./videoNode.js";

/** Plain, serializable parameter descriptions, shared by the catalog and strict agent validation. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export interface ParameterSpec {
  readonly type: "string" | "number" | "integer" | "boolean" | "object" | "array";
  readonly nullable?: boolean;
  readonly required?: boolean;
  readonly enum?: readonly (string | number | boolean)[];
  readonly default?: unknown;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly items?: ParameterSpec;
  readonly properties?: Readonly<Record<string, ParameterSpec>>;
  /** fal options depend on falModel; the existing fal parser enforces these variants. */
  readonly byModel?: Readonly<Record<string, Partial<ParameterSpec>>>;
}

const text: ParameterSpec = { type: "string" };
const flag: ParameterSpec = { type: "boolean" };
const strings: ParameterSpec = { type: "array", items: text };
const prompt: ParameterSpec = { type: "string", default: "" };
const reasoning: ParameterSpec = { type: "string", enum: ["none", "low", "medium", "high", "xhigh", "max"] };
const characterSheet: ParameterSpec = {
  type: "object",
  properties: Object.fromEntries(CHARACTER_SHEET_FIELDS.map((key) => [key, {
    type: "string", maxLength: CHARACTER_SHEET_FIELD_MAX, default: CHARACTER_SHEET_DEFAULTS[key],
  } satisfies ParameterSpec])),
};

// The styling (worn-look) node: option values are the table's own (an empty string is "unspecified"), a slot holds 1..6 library paths.
const styling: ParameterSpec = { type: "object", properties: {
  ...Object.fromEntries(Object.entries(STYLING_GROUP_FIELDS).map(([group, fields]) => [group, { type: "object", properties: Object.fromEntries(fields.map((field) => {
    const values = [...new Set(["", ...stylingChoicesOf(`${group}.${field}`).map((choice) => choice.value)])];
    return [field, field === "extra" ? { type: "string", maxLength: STYLING_FREE_TEXT_MAX } : { type: "string", enum: values }] satisfies [string, ParameterSpec];
  })) } satisfies ParameterSpec])),
  freePrompt: { type: "string", maxLength: STYLING_FREE_TEXT_MAX }, freePromptRefined: { type: "string", maxLength: STYLING_FREE_TEXT_MAX },
} };
const stylingSlots: ParameterSpec = { type: "object", properties: Object.fromEntries(STYLING_SLOTS.map((slot) => [slot, { type: "object", properties: {
  referencePaths: { type: "array", items: text, minItems: 1, maxItems: 6, required: true },
} } satisfies ParameterSpec])) };

const requestOptions: ParameterSpec = { type: "object", properties: {
  // Vocabulary of bin/lib/workflowQualityEdit.ts; lane/model availability is checked at planning time.
  quality: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
  size: text, format: { type: "string", enum: ["png", "jpeg", "webp"] },
  moderation: { type: "string", enum: ["low", "auto"] },
  imageToolModel: { type: "string", enum: ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare"], nullable: true },
  reasoningEffort: reasoning, webSearchEnabled: flag, seed: { type: "integer", minimum: 0 },
} };

const workflowDraft: ParameterSpec = { type: "object", properties: {
  version: { type: "integer", enum: [1] }, presetIds: { ...strings, maxItems: 100 },
  insertedPrompts: { type: "array", maxItems: 100, items: { type: "object", properties: {
    id: { ...text, maxLength: 128, required: true }, name: { ...text, maxLength: 200, required: true }, text: { ...text, maxLength: 20_000, required: true },
    placement: { type: "string", enum: ["before", "after"] },
  } } },
  promptMode: { type: "string", enum: ["auto", "direct"], required: true },
  requestOptions,
} };

const falVariants = (select: (model: (typeof FAL_VIDEO_MODELS)[number]) => Partial<ParameterSpec>) =>
  Object.fromEntries(FAL_VIDEO_MODELS.map((model) => [model, select(model)]));

export const NODE_PARAM_SPECS: Readonly<Record<WorkflowNodeType, Readonly<Record<string, ParameterSpec>>>> = {
  "text.input": { prompt, characterSheet, workflowDraft, styling, slots: stylingSlots },
  "mpw.enhance": {
    prompt, mpwEnabled: { type: "boolean", default: true }, authModelNode: flag,
    mpwEngine: { type: "string", enum: MPW_ENGINES, default: "codex" }, mpwModel: text,
    mpwVariation: { type: "object", properties: { spread: { type: "string", enum: ["subtle", "moderate", "wide"], required: true } } },
  },
  "element.reference": {
    elementId: { type: "string", nullable: true }, elementName: text,
    referencePaths: { type: "array", items: text, minItems: 1, maxItems: 6 },
    characterSheetReference: { type: "string", enum: ["face", "outfit"] },
    refCount: { type: "integer", minimum: 0 }, missing: flag,
    resolvedRevision: { type: "integer", nullable: true }, notesPreview: text, thumbnailUrl: { type: "string", nullable: true },
  },
  "image.generate": {
    prompt, provider: { type: "string", nullable: true }, model: { type: "string", nullable: true },
    size: { type: "string", nullable: true }, reasoningEffort: reasoning, workflowDraft,
    n: { type: "integer", minimum: 1, maximum: 100, default: 1 },
  },
  "video.generate": {
    prompt,
    videoResolution: { type: "string", enum: VIDEO_RESOLUTIONS, default: VIDEO_NODE_DEFAULTS.resolution },
    videoAspectRatio: { type: "string", enum: VIDEO_ASPECT_RATIOS, default: VIDEO_NODE_DEFAULTS.aspectRatio },
    videoDuration: { type: "integer", minimum: VIDEO_DURATION_MIN, maximum: VIDEO_DURATION_MAX, default: VIDEO_NODE_DEFAULTS.duration },
    videoImageRole: { type: "string", enum: VIDEO_IMAGE_ROLES, default: VIDEO_NODE_DEFAULTS.imageRole },
  },
  "video.fal": {
    prompt, falModel: { type: "string", enum: FAL_VIDEO_MODELS, required: true },
    falDuration: { type: "integer", default: FAL_VIDEO_DEFAULT_DURATION,
      byModel: falVariants((model) => ({ minimum: FAL_VIDEO_SPECS[model].duration.min, maximum: FAL_VIDEO_SPECS[model].duration.max })) },
    falResolution: { type: "string", enum: FAL_VIDEO_RESOLUTIONS, default: FAL_VIDEO_DEFAULT_RESOLUTION },
    falAspectRatio: { type: "string", byModel: falVariants((model) => ({
      enum: FAL_VIDEO_SPECS[model].aspectRatios["text-to-video"] ?? [],
      default: FAL_VIDEO_SPECS[model].defaultAspectRatio["text-to-video"],
    })) },
    falAudio: { type: "boolean", default: true },
    falEndFrame: { type: "boolean", default: false, byModel: falVariants((model) => ({ enum: FAL_VIDEO_SPECS[model].endFrame ? [true, false] : [false] })) },
  },
  "image.save": { label: text },
  "text.save": { label: text },
  // The names `prompt` and `size` are not used: the generic image-node paths (the shared inspector textarea, template bindings, size
  // resolution) read those keys. The split nodes keep their own, so no such path can mistake a layer description for a prompt.
  "image.layers": {
    layersPrompt: { type: "string", maxLength: LAYERS_PROMPT_MAX, default: "" },
    layersSize: { type: "string", enum: LAYERS_SIZES, default: LAYERS_DEFAULT_SIZE },
    maxImages: { type: "integer", minimum: LAYERS_MAX_IMAGES_MIN, maximum: LAYERS_MAX_IMAGES_MAX, default: LAYERS_DEFAULT_MAX_IMAGES },
    textRecognition: { type: "boolean", default: LAYERS_DEFAULT_TEXT_RECOGNITION },
  },
  "image.segment": {},
  // Which item of the upstream split result the pick node is meant to hand on: `split.items[].index` (1 is the base image of a layer
  // decomposition). Only the intent is a parameter; the file really chosen is a run fact (`pickBinding`, runtimeFields.ts).
  "image.pick": { pickIndex: { type: "integer", minimum: 0, nullable: true, default: null } },
};

/** Every code `validateAgentWorkflow` can report: the structural ones of validateWorkflow plus the parameter and size ones. */
export const AGENT_WORKFLOW_ISSUE_CODES = [...WORKFLOW_ISSUE_CODES, "PARAM_UNKNOWN", "PARAM_INVALID", "PARAM_REQUIRED", "GRAPH_TOO_LARGE"] as const;

export interface AgentWorkflowIssue {
  readonly code: (typeof AGENT_WORKFLOW_ISSUE_CODES)[number];
  readonly message: string;
  readonly node?: string;
  readonly edge?: number;
  readonly path?: string;
}

function objectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesType(value: unknown, spec: ParameterSpec): boolean {
  if (value === null) return spec.nullable === true;
  switch (spec.type) {
    case "integer": return typeof value === "number" && Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "array": return Array.isArray(value);
    case "object": return objectValue(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
  }
}

function valueIssues(value: unknown, spec: ParameterSpec, node: string, path: string): AgentWorkflowIssue[] {
  const invalid = (message: string): AgentWorkflowIssue[] => [{ code: "PARAM_INVALID", message, node, path }];
  if (!matchesType(value, spec)) return invalid(`${path} must be ${spec.type}${spec.nullable ? " or null" : ""}`);
  if (value === null) return [];
  if (spec.enum && !spec.enum.some((allowed) => allowed === value)) return invalid(`${path} must be one of: ${spec.enum.join(", ")}`);
  if (typeof value === "number" && ((spec.minimum !== undefined && value < spec.minimum) || (spec.maximum !== undefined && value > spec.maximum))) {
    return invalid(`${path} is outside the allowed range`);
  }
  if (typeof value === "string" && spec.maxLength !== undefined && Array.from(value).length > spec.maxLength) return invalid(`${path} is too long`);
  if (Array.isArray(value)) {
    if ((spec.minItems !== undefined && value.length < spec.minItems) || (spec.maxItems !== undefined && value.length > spec.maxItems)) return invalid(`${path} has an invalid item count`);
    const itemSpec = spec.items;
    return itemSpec ? value.flatMap((item, index) => valueIssues(item, itemSpec, node, `${path}.${index}`)) : [];
  }
  return objectValue(value) ? objectIssues(value, spec.properties ?? {}, node, path) : [];
}

function objectIssues(value: Readonly<Record<string, unknown>>, specs: Readonly<Record<string, ParameterSpec>>, node: string, path: string): AgentWorkflowIssue[] {
  const issues: AgentWorkflowIssue[] = [];
  for (const [key, item] of Object.entries(value)) {
    const spec = Object.hasOwn(specs, key) ? specs[key] : undefined;
    if (!spec) issues.push({ code: "PARAM_UNKNOWN", message: `unknown parameter ${key}`, node, path: `${path}.${key}` });
    else issues.push(...valueIssues(item, spec, node, `${path}.${key}`));
  }
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.required && !Object.hasOwn(value, key)) issues.push({ code: "PARAM_REQUIRED", message: `${key} is required`, node, path: `${path}.${key}` });
  }
  return issues;
}

/** Strict opt-in boundary for authored documents. Session saving and validateWorkflow stay permissive. Defaults are descriptive, never inserted. */
export function validateAgentWorkflow(doc: unknown): { readonly ok: boolean; readonly issues: readonly AgentWorkflowIssue[] } {
  const parsed = WorkflowSchema.safeParse(doc);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({
    code: "SCHEMA_INVALID", message: issue.message, path: issue.path.join("."),
  })) };
  const workflow = parsed.data;
  const issues: AgentWorkflowIssue[] = [...validateWorkflow(workflow, {
    capabilityCheck: (node, inbound) => [...videoNodeCheck(node, inbound), ...falVideoNodeCheck(node, inbound)],
  }).issues];
  if (workflow.nodes.length > GRAPH_MAX_NODES || workflow.edges.length > GRAPH_MAX_EDGES) {
    issues.push({ code: "GRAPH_TOO_LARGE", message: `at most ${GRAPH_MAX_NODES} nodes and ${GRAPH_MAX_EDGES} edges are allowed` });
  }
  workflow.nodes.forEach((node, index) => {
    if (!isWorkflowNodeType(node.type)) return;
    const path = `nodes.${index}.params`;
    issues.push(...objectIssues(node.params, NODE_PARAM_SPECS[node.type], node.id, path));
    if (node.type === "image.layers" && typeof node.params.layersPrompt === "string" && layersPromptProblem(node.params.layersPrompt) !== null
      && !issues.some((issue) => issue.node === node.id && issue.path === `${path}.layersPrompt`)) {
      issues.push({ code: "PARAM_INVALID", message: "layersPrompt is too long or has a <bbox> that is not four numbers from 0 to 1000 with x1 < x2 and y1 < y2", node: node.id, path: `${path}.layersPrompt` });
    }
    if (node.type === "element.reference" && node.params.referencePaths !== undefined && referencePathsOf(node.params.referencePaths) === null) {
      issues.push({ code: "PARAM_INVALID", message: "referencePaths must name 1..6 images inside the generated library", node: node.id, path: `${path}.referencePaths` });
    }
    if (node.type === "text.input" && isRecord(node.params.slots)) {
      for (const [slot, entry] of Object.entries(node.params.slots)) {
        if (!isRecord(entry) || referencePathsOf(entry.referencePaths) === null) {
          issues.push({ code: "PARAM_INVALID", message: "referencePaths must name 1..6 images inside the generated library", node: node.id, path: `${path}.slots.${slot}.referencePaths` });
        }
      }
    }
  });
  return { ok: issues.length === 0, issues };
}
