import { fetchApi } from "./api-core";
import { storedZip, type ZipEntry } from "./storedZip";
import { isSplitNode } from "./splitNodeKind";
import { splitInFlight, splitStateOf } from "./splitNode";
import type { GraphNode, GraphEdge } from "../store/storeTypes";

/**
 * The images a node offers a save node: a split node's whole result (every file it listed), a generator's batch, or the one image it shows.
 * A pick node is the last: its one file is its `imageUrl` (derived, and empty while its choice is out of date), so it asks nothing here.
 */
function offeredImages(node: GraphNode): string[] {
  if (isSplitNode(node)) return splitStateOf(node.data).items.map(item => item.url);
  return node.data.batchImages !== undefined ? node.data.batchImages.map(image => image.url) : node.data.imageUrl ? [node.data.imageUrl] : [];
}

export function savedNodeImages(id: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
  const sources = new Set(edges.filter(edge => edge.target === id).map(edge => edge.source));
  return [...new Set(nodes.filter(node => sources.has(node.id)).flatMap(offeredImages))];
}

/**
 * The prompt each image was sent with, for the images of a node whose images were each written their own (a varying writer,
 * U3c). A node whose images share one prompt adds nothing: the slides then look as they always did.
 */
export function savedNodeImagePrompts(id: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): ReadonlyMap<string, string> {
  const sources = new Set(edges.filter(edge => edge.target === id).map(edge => edge.source));
  const prompts = new Map<string, string>();
  for (const node of nodes) {
    const batch = sources.has(node.id) ? node.data.batchImages ?? [] : [];
    if (new Set(batch.map(image => image.prompt ?? "")).size < 2) continue;
    for (const image of batch) if (image.prompt) prompts.set(image.url, image.prompt);
  }
  return prompts;
}

/** True when an output of this node goes to a save node. Only then are its results seen there and its own preview folded. */
export function feedsSaveNode(id: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): boolean {
  return edges.some(edge => edge.source === id && nodes.some(node => node.id === edge.target && node.type === "imageSaveNode"));
}

/** How far the generators feeding this save node are; null while none of them is generating. */
export function savingProgress(id: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): { done: number; total: number } | null {
  const sources = new Set(edges.filter(edge => edge.target === id).map(edge => edge.source));
  let done = 0, total = 0, working = false;
  for (const node of nodes) {
    // A split node is one request: it counts as one image still to come while it is open. A pick node makes none, so it is not asked.
    if (sources.has(node.id) && isSplitNode(node) && splitInFlight(splitStateOf(node.data))) { working = true; total += 1; continue; }
    if (!sources.has(node.id) || node.type !== "imageNode" || (node.data.status !== "pending" && node.data.status !== "reconciling")) continue;
    const made = node.data.batchImages?.length ?? 0;
    working = true; done += made; total += Math.max(node.data.batchTotal ?? node.data.n ?? 1, made);
  }
  return working ? { done, total } : null;
}

/**
 * A file a save node may fetch: a flat `/generated/` file, or one cut-out of the segmenter in its own `segments/<sha-256>/` folder (the one place a path
 * below `/generated/` is accepted). The file name it is saved under is flat either way: a cut-out's folder becomes part of its name, so a zip has no
 * folders and two cut-outs of different pictures never share a name.
 */
const SAVABLE_IMAGE = /^\/generated\/(?:[^/?#]+|segments\/[0-9a-f]{64}\/\d+\.png)$/;
export function savedImageName(url: string): string {
  const name = decodeURIComponent(url.slice("/generated/".length));
  const cut = /^segments\/([0-9a-f]{64})\/(\d+\.png)$/.exec(name);
  return cut ? `seg_${cut[1]}_${cut[2]}` : name;
}

export async function imageArchive(urls: readonly string[]): Promise<Uint8Array> {
  const entries: ZipEntry[] = [];
  for (const url of urls) {
    if (!SAVABLE_IMAGE.test(url)) throw new Error("INVALID_IMAGE_SOURCE");
    const response = await fetchApi(url);
    if (!response.ok) throw new Error(`IMAGE_DOWNLOAD_${response.status}`);
    entries.push({ name: savedImageName(url), bytes: new Uint8Array(await response.arrayBuffer()) });
  }
  return storedZip(entries);
}

/** Saves one generated image under its own file name; only same-origin `/generated/` files are accepted. */
export async function downloadImage(url: string): Promise<void> {
  if (!SAVABLE_IMAGE.test(url)) throw new Error("INVALID_IMAGE_SOURCE");
  const filename = savedImageName(url);
  const response = await fetchApi(url);
  if (!response.ok) throw new Error(`IMAGE_DOWNLOAD_${response.status}`);
  downloadBlob(await response.blob(), filename);
}

export async function downloadImageArchive(urls: readonly string[]): Promise<void> {
  const bytes = await imageArchive(urls), blob = new Blob([new Uint8Array(bytes)], { type: "application/zip" });
  downloadBlob(blob, "HeiTuz-images.zip");
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob), anchor = document.createElement("a");
  try { anchor.href = url; anchor.download = filename; anchor.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
}
