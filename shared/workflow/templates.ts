import { z } from "zod";
import { MPW_ENGINES, ReferenceInputSchema, type ReferenceInput } from "../run/settings.js";
import { WORKFLOW_SCHEMA_ID, type Workflow } from "./schema.js";

/**
 * Built-in workflow templates. A template is a workflow plus the parameters it exposes; the form of the app is the screen
 * that draws one template's exposed parameters. Running the form instantiates the template with the user's values and
 * plans the result exactly as a saved graph is planned, so the form and the graph are one engine with two ways in.
 *
 * `basic-image`: text -> MPW (can be bypassed) -> image.generate.
 */

export const BASIC_IMAGE_TEMPLATE_ID = "basic-image";
export const BASIC_IMAGE_TEMPLATE_VERSION = 1;

/** Node ids of the template instance. Fixed, so an instance is the same workflow whoever builds it. */
export const BASIC_IMAGE_NODES = { text: "text", mpw: "mpw", image: "image" } as const;

interface ExposedSpec {
  readonly key: string;
  readonly node: string;
  /** Dotted path into the node's params. */
  readonly param: string;
  readonly schema: z.ZodType<unknown>;
  readonly label: string;
}

const str = (max: number) => z.string().max(max);

const EXPOSED: readonly ExposedSpec[] = [
  { key: "prompt", node: "text", param: "prompt", schema: str(100_000), label: "프롬프트" },
  { key: "mpwEnabled", node: "mpw", param: "mpwEnabled", schema: z.boolean(), label: "MPW로 다듬기" },
  { key: "mpwEngine", node: "mpw", param: "mpwEngine", schema: z.enum(MPW_ENGINES), label: "MPW 엔진" },
  { key: "mpwModel", node: "mpw", param: "mpwModel", schema: str(120), label: "MPW 모델" },
  { key: "provider", node: "image", param: "provider", schema: str(64), label: "경로" },
  { key: "model", node: "image", param: "model", schema: str(160), label: "모델" },
  { key: "size", node: "image", param: "size", schema: str(64), label: "크기" },
  { key: "quality", node: "image", param: "workflowDraft.requestOptions.quality", schema: str(32), label: "품질" },
  { key: "format", node: "image", param: "workflowDraft.requestOptions.format", schema: str(16), label: "형식" },
  { key: "moderation", node: "image", param: "workflowDraft.requestOptions.moderation", schema: str(16), label: "검열 강도" },
  { key: "imageToolModel", node: "image", param: "workflowDraft.requestOptions.imageToolModel", schema: str(64).nullable(), label: "이미지 도구 모델" },
  { key: "reasoningEffort", node: "image", param: "workflowDraft.requestOptions.reasoningEffort", schema: str(16), label: "추론 강도" },
  { key: "webSearchEnabled", node: "image", param: "workflowDraft.requestOptions.webSearchEnabled", schema: z.boolean(), label: "웹 검색" },
  { key: "promptMode", node: "image", param: "workflowDraft.promptMode", schema: z.enum(["auto", "direct"]), label: "프롬프트 처리" },
  // Images the app holds are not a parameter of the workflow: they are an input of the image node (see ReferenceInput).
  { key: "references", node: "image", param: "referenceImages", schema: z.array(ReferenceInputSchema).max(32), label: "레퍼런스" },
];

export interface TemplateInfo {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly exposed: ReadonlyArray<{ readonly key: string; readonly node: string; readonly param: string; readonly label: string }>;
}

export interface WorkflowTemplate extends TemplateInfo {
  readonly workflow: Workflow;
}

function baseWorkflow(): Workflow {
  const n = BASIC_IMAGE_NODES;
  return {
    schema: WORKFLOW_SCHEMA_ID,
    nodes: [
      { id: n.text, type: "text.input", typeVersion: 1, params: { prompt: "" }, ui: { x: 0, y: 0 } },
      { id: n.mpw, type: "mpw.enhance", typeVersion: 1, params: { mpwEnabled: false }, ui: { x: 260, y: 0 } },
      { id: n.image, type: "image.generate", typeVersion: 1, params: {}, ui: { x: 520, y: 0 } },
    ],
    edges: [
      { from: { node: n.text, port: "text" }, to: { node: n.mpw, port: "prompt" }, index: 0 },
      { from: { node: n.mpw, port: "text" }, to: { node: n.image, port: "prompt" }, index: 0 },
    ],
    exposed: EXPOSED.map(({ key, node, param }) => ({ key, node, param })),
  };
}

export const BUILT_IN_TEMPLATES: readonly WorkflowTemplate[] = [{
  id: BASIC_IMAGE_TEMPLATE_ID, version: BASIC_IMAGE_TEMPLATE_VERSION, title: "기본 이미지",
  exposed: EXPOSED.map(({ key, node, param, label }) => ({ key, node, param, label })),
  workflow: baseWorkflow(),
}];

export function findTemplate(id: string, version?: number): WorkflowTemplate | undefined {
  return BUILT_IN_TEMPLATES.find((template) => template.id === id && (version === undefined || template.version === version));
}

export class TemplateBindingError extends Error {
  constructor(readonly code: "TEMPLATE_NOT_FOUND" | "TEMPLATE_BINDING_UNKNOWN" | "TEMPLATE_BINDING_INVALID", message: string, readonly key?: string) {
    super(message);
  }
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    cursor = (next && typeof next === "object" && !Array.isArray(next) ? next : (cursor[part] = {})) as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]!] = value;
}

export interface TemplateInstance {
  readonly template: WorkflowTemplate;
  readonly workflow: Workflow;
  /** The bindings that were given and accepted, by key (references as given). */
  readonly bindings: Readonly<Record<string, unknown>>;
  /** The references the form holds for the image node: they are inputs, not parameters. */
  readonly references: readonly ReferenceInput[];
}

/**
 * The template with the user's values applied. Unknown keys and values of the wrong shape are refused, not ignored: a
 * form that sends something the template does not take is a bug that should be seen.
 */
export function instantiateTemplate(id: string, version: number | undefined, bindings: Readonly<Record<string, unknown>>): TemplateInstance {
  const template = findTemplate(id, version);
  if (!template) throw new TemplateBindingError("TEMPLATE_NOT_FOUND", `No built-in template ${id}${version === undefined ? "" : `@${version}`}`);
  const workflow = structuredClone(template.workflow) as Workflow;
  const byId = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const accepted: Record<string, unknown> = {};
  let references: readonly ReferenceInput[] = [];
  for (const [key, value] of Object.entries(bindings)) {
    const spec = EXPOSED.find((entry) => entry.key === key);
    if (!spec) throw new TemplateBindingError("TEMPLATE_BINDING_UNKNOWN", `The template ${id} exposes no parameter ${key}`, key);
    const parsed = spec.schema.safeParse(value);
    if (!parsed.success) throw new TemplateBindingError("TEMPLATE_BINDING_INVALID", `The value of ${key} is not valid`, key);
    accepted[key] = parsed.data;
    if (key === "references") { references = parsed.data as ReferenceInput[]; continue; }
    setPath(byId.get(spec.node)!.params, spec.param, parsed.data);
  }
  return { template, workflow, bindings: accepted, references };
}
