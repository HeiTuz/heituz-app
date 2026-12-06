import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { incomingPromptEdge, promptNodeKind, workflowRenderer } from "./workflowPrompt";

/**
 * The name a person reads for a node (plan v2 S7): "Image #2", or "Image #2 · the start of the sentence it is made from". The workflow
 * plan, the output review and the node's heading all call this one function, so a node is never "nc_8f2a1b" in one place and a model name in
 * another. The id stays in the graph and, in a development build, beside the name; it is not what a person is asked to read.
 *
 * Pure: no React, no store, no translation. The words come in as `NodeWords` (see i18n/uiWorkflow.ts).
 */

export type NodeKind = "image" | "text" | "mpw" | "element" | "imageSave" | "textSave" | "video" | "layers" | "segment" | "pick" | "other";

export interface NodeWords {
  readonly kinds: Readonly<Record<NodeKind, string>>;
  /** "Image #2" from the kind's word and the place among the nodes of that kind. */
  readonly name: (kind: string, n: number) => string;
  /** The name with the sentence it is made from. */
  readonly hinted: (name: string, hint: string) => string;
}

type Graph = { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };

/** The renderer that draws a node says what it is (the same decision the canvas makes). A fal video node is a video node to a reader. */
const KIND_OF_RENDERER: Readonly<Record<string, NodeKind>> = {
  imageNode: "image", textNode: "text", mpwNode: "mpw", elementReferenceNode: "element", imageSaveNode: "imageSave", textSaveNode: "textSave",
  videoNode: "video", falVideoNode: "video", layersNode: "layers", segmentNode: "segment", pickNode: "pick",
};

const rendererOf = (node: GraphNode): string => workflowRenderer(node.type, node.data as unknown as Record<string, unknown>);

export function nodeKindOf(node: GraphNode): NodeKind {
  return KIND_OF_RENDERER[rendererOf(node)] ?? "other";
}

/** How much of a sentence goes into a name. */
export const HINT_LENGTH = 24;
const HOPS = 8;

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > HINT_LENGTH ? `${flat.slice(0, HINT_LENGTH)}…` : flat;
}

/** The sentence a node is made from: the nearest text node upstream on its prompt link, else its own prompt. Empty when there is none. */
export function nodeHintOf(graph: Graph, node: GraphNode): string {
  let at: GraphNode | undefined = node;
  for (let hop = 0; hop < HOPS && at; hop += 1) {
    const link = incomingPromptEdge(graph.edges, at.id);
    const source = link ? graph.nodes.find((candidate) => candidate.id === link.source) : undefined;
    if (!source) break;
    if (promptNodeKind(source) === "text" && source.data.prompt?.trim()) return shorten(source.data.prompt);
    at = source;
  }
  return shorten(node.data.prompt ?? "");
}

/** The one-based place of a node among the nodes of its kind, in the order the graph holds them. */
export function nodeOrdinalOf(graph: Graph, node: GraphNode): number {
  const kind = nodeKindOf(node);
  let place = 0;
  for (const candidate of graph.nodes) {
    if (nodeKindOf(candidate) === kind) place += 1;
    if (candidate.id === node.id) return place;
  }
  return place + 1;
}

/** The name of the node `id`, or an empty string when the graph has no such node (the caller then has nothing honest to show). */
export function nodeDisplayName(graph: Graph, id: string, words: NodeWords, options: { readonly hint?: boolean } = {}): string {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node) return "";
  const base = words.name(words.kinds[nodeKindOf(node)], nodeOrdinalOf(graph, node));
  const hint = options.hint === false ? "" : nodeHintOf(graph, node);
  return hint ? words.hinted(base, hint) : base;
}
