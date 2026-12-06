import type { GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";
import { FORM_FIELDS, FORM_NODES, bindingsKeyOf, laneTakesTemplate, type FormBindings, type FormNodeId } from "./basicImageForm";
import { isMpwFinal, mpwFinalContext } from "./mpwPreferences";
import { promptNodeKind } from "./workflowPrompt";

/**
 * The create form and the canvas are two ways into one workflow, `basic-image`: text -> image, with an MPW node in between only
 * when the form's MPW switch is on (a node the user wired into the canvas is always on). This file turns the form's bindings into
 * the canvas nodes of that workflow and back. It reads and writes the node's `data` by the same dotted
 * `param` paths the template exposes (`FORM_FIELDS`), so the nodes carry the template's parameters and nothing the template does
 * not have. Nothing here calls the server: opening a workflow is a local act (no submission, no MPW, no credits).
 */

/** Where the three nodes sit. Wider than the template's own 0/260/520 because a canvas card is 280px wide. */
const POSITION: Readonly<Record<FormNodeId, { x: number; y: number }>> = {
  text: { x: 0, y: 0 }, mpw: { x: 360, y: 0 }, image: { x: 720, y: 0 },
};
const RENDERER: Readonly<Record<FormNodeId, string>> = { text: "textNode", mpw: "mpwNode", image: "imageNode" };
const NODE_ORDER: readonly FormNodeId[] = [FORM_NODES.text, FORM_NODES.mpw, FORM_NODES.image];

export type CanvasGraph = { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };

/** Why the bindings cannot be drawn: a reference named by hash has no bytes the canvas could hold. */
export class BasicImageCanvasError extends Error {
  constructor(readonly code: "REFERENCE_NOT_EMBEDDABLE") {
    super(code);
  }
}

type Bag = Record<string, unknown>;

function setPath(target: Bag, path: string, value: unknown): void {
  const parts = path.split(".");
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    cursor = (next && typeof next === "object" && !Array.isArray(next) ? next : (cursor[part] = {})) as Bag;
  }
  cursor[parts[parts.length - 1]!] = value;
}

function getPath(source: Bag, path: string): unknown {
  let cursor: unknown = source;
  for (const part of path.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Bag)[part];
  }
  return cursor;
}

function emptyData(id: string): Bag {
  return { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
}

/**
 * The nodes and edges of `basic-image` filled with these values: text -> MPW -> image when the form's MPW switch is on, text -> image
 * when it is off (an MPW node the user would not use is not worth drawing). Fixed ids: an instance is the same workflow whoever draws it.
 */
export function toCanvasGraph(bindings: FormBindings): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const references = bindings.references === undefined ? [] : bindings.references as unknown[];
  if (!references.every((ref): ref is string => typeof ref === "string")) throw new BasicImageCanvasError("REFERENCE_NOT_EMBEDDABLE");
  const data: Record<FormNodeId, Bag> = {
    text: { ...emptyData("text"), nodeType: "text-input" },
    // The canvas node carries no `mpwEnabled` at all: a wired node is one the user means to use (absent means on).
    mpw: { ...emptyData("mpw"), nodeType: "mpw" },
    image: emptyData("image"),
  };
  const mpw = bindings.mpwEnabled === true;
  for (const field of FORM_FIELDS) {
    const value = bindings[field.key];
    if (field.key === "references" || value === undefined) continue;
    // The switch itself is not a property of the node, and MPW engine/model belong to a node that is drawn.
    if (field.key === "mpwEnabled" || (!mpw && (field.key === "mpwEngine" || field.key === "mpwModel"))) continue;
    setPath(data[field.node], field.param, value);
  }
  if (references.length) data.image.referenceImages = [...references];
  const order: readonly FormNodeId[] = mpw ? NODE_ORDER : [FORM_NODES.text, FORM_NODES.image];
  const nodes = order.map((id) => ({ id, type: RENDERER[id], position: { ...POSITION[id] }, data: data[id] as unknown as ImageNodeData }) as GraphNode);
  const pairs: ReadonlyArray<readonly [FormNodeId, FormNodeId]> = mpw
    ? [[FORM_NODES.text, FORM_NODES.mpw], [FORM_NODES.mpw, FORM_NODES.image]]
    : [[FORM_NODES.text, FORM_NODES.image]];
  const edges = pairs.map(([source, target]) =>
    ({ id: `${source}:${target}`, source, target, sourceHandle: "prompt-out", targetHandle: "prompt-in" }) as GraphEdge);
  return { nodes, edges };
}

/**
 * The canvas is the shape of `basic-image`: one text node and one image node, with one MPW node in between or none at all, the text
 * leading into the image's prompt either way, and nothing else. The shape is judged by node types and edges, never by ids (the plan
 * hash does not read ids).
 */
export function isBasicImageShape(canvas: CanvasGraph): boolean {
  const withMpw = canvas.nodes.length === 3 && canvas.edges.length === 2;
  const withoutMpw = canvas.nodes.length === 2 && canvas.edges.length === 1;
  if (!withMpw && !withoutMpw) return false;
  const kind = (node: GraphNode) => promptNodeKind(node as { type?: string; data?: Record<string, unknown> }) ?? (node.type === "imageNode" ? "image" : null);
  const byKind = (wanted: string) => canvas.nodes.filter((node) => kind(node) === wanted);
  const [text, mpw, image] = [byKind("text"), byKind("mpw"), byKind("image")];
  if (text.length !== 1 || image.length !== 1 || mpw.length !== (withMpw ? 1 : 0)) return false;
  const links = (source: GraphNode, target: GraphNode) =>
    canvas.edges.some((edge) => edge.source === source.id && edge.target === target.id && edge.targetHandle === "prompt-in");
  return withMpw ? links(text[0]!, mpw[0]!) && links(mpw[0]!, image[0]!) : links(text[0]!, image[0]!);
}

/** What the form cannot hold: presets and inserted prompts of an older draft, and the sign-in model node. */
function carriesOnlyFormValues(nodes: Readonly<Partial<Record<FormNodeId, Bag>> & { text: Bag; image: Bag }>): boolean {
  if (nodes.mpw?.authModelNode) return false;
  for (const node of [nodes.text, nodes.image]) {
    const draft = node.workflowDraft as Bag | undefined;
    if (!draft) continue;
    if (Array.isArray(draft.presetIds) && draft.presetIds.length) return false;
    if (Array.isArray(draft.insertedPrompts) && draft.insertedPrompts.length) return false;
  }
  return true;
}

/**
 * The form's values read back from a canvas of that shape, or null when the canvas is something else or holds what the form
 * cannot. A reloaded node reports an absent model or size as null; that is "not set", the same as the key missing.
 */
export function bindingsOfCanvas(canvas: CanvasGraph): FormBindings | null {
  if (!isBasicImageShape(canvas)) return null;
  const pick = (kind: "text" | "mpw" | "image") =>
    canvas.nodes.find((node) => (promptNodeKind(node as { type?: string; data?: Record<string, unknown> }) ?? "image") === kind)?.data as unknown as Bag | undefined;
  // Without an MPW node the form's own switch is off; the MPW fields are not read at all (there is no node to keep them on).
  const data = { text: pick("text")!, mpw: pick("mpw"), image: pick("image")! };
  if (!carriesOnlyFormValues(data)) return null;
  // A lane the template does not take stays on the classic path: a canvas that carries one is not "the form's workflow".
  const lane = getPath(data.image, "provider");
  if (typeof lane === "string" && !laneTakesTemplate(lane)) return null;
  const bindings: Record<string, unknown> = {};
  // No MPW node means the form's switch is off. With one, an absent field means on, as the engine reads it (a node the user wired
  // up is meant to run); an older node that still says `mpwEnabled: false` is read as off, so it stays out of a billed call.
  const mpwEnabled = data.mpw === undefined ? false : data.mpw.mpwEnabled !== false;
  for (const field of FORM_FIELDS) {
    if (field.key === "references") continue;
    const value = field.key === "mpwEnabled" ? mpwEnabled : getPath(data[field.node] ?? {}, field.param);
    if (value === undefined || (value === null && field.key !== "imageToolModel")) continue;
    bindings[field.key] = value;
  }
  bindings.prompt = typeof data.text.prompt === "string" ? data.text.prompt : "";
  const references = data.image.referenceImages;
  if (Array.isArray(references) && references.length) bindings.references = references.filter((ref): ref is string => typeof ref === "string");
  return bindings as FormBindings;
}

export type FormBanner = "same" | "changed" | null;

/** The canvas banner: the same configuration as the form, or a session opened from the form that no longer is one. */
export function formBannerOf(canvas: CanvasGraph, openedFromForm: boolean): FormBanner {
  if (bindingsOfCanvas(canvas) !== null) return "same";
  return openedFromForm ? "changed" : null;
}

/**
 * The prompt the workflow starts from. The input of a cached MPW final is the text the user wrote before MPW polished it, and
 * the workflow's own MPW step runs on that, so the polished text is not carried over (it would be polished twice).
 */
export function workflowOpenPrompt(composed: string, mpwEnabled: boolean): string {
  if (!mpwEnabled || !isMpwFinal(composed)) return composed;
  const original = mpwFinalContext(composed)?.input;
  if (original === undefined) throw new Error("MPW_ORIGINAL_MISSING");
  return original;
}

const SESSIONS_KEY = "imggen2.formWorkflowSessions";
const SESSIONS_KEPT = 100;

function readSessions(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "null") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch { return {}; }
}

/** Per-viewer convenience: the session this form's values were last opened in, so opening them again moves there. */
export function formWorkflowSessionFor(bindings: FormBindings): string | null {
  const id = readSessions()[bindingsKeyOf(bindings)];
  return typeof id === "string" ? id : null;
}

export function rememberFormWorkflowSession(bindings: FormBindings, sessionId: string): void {
  try {
    const kept = Object.entries(readSessions()).filter(([key]) => key !== bindingsKeyOf(bindings)).slice(1 - SESSIONS_KEPT);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(Object.fromEntries([...kept, [bindingsKeyOf(bindings), sessionId]])));
  } catch { /* the mapping is a convenience: without it the form opens a new session each time */ }
}

export function isFormWorkflowSession(sessionId: string | null): boolean {
  return sessionId !== null && Object.values(readSessions()).includes(sessionId);
}
