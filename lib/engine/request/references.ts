import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import type Database from "better-sqlite3";
import type { ReferenceInput, Workflow } from "../../../shared/index.js";
import type { WorkflowNode } from "../../../shared/index.js";
import { referencePathsOf } from "../../../shared/workflow/referencePaths.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { getElementById } from "../../assetsStore.js";
import { inspectPublished } from "../../atomicPublish.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import { shrinkReferenceToLimit } from "../../referenceLimitShrink.js";
import { findResultBySha256 } from "../ledger.js";
import { sha256Base64 } from "../hash.js";
import { composeStylingPrompt, stylingProblems, stylingSlotInputs, type StylingSlotInput } from "../../../shared/workflow/styling.js";
import { staticPromptText } from "./promptChain.js";

/** A request that cannot be built; the planner turns it into a rejection that names the node. */
export class RequestBuildError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly nodeId?: string) {
    super(message);
  }
}

/** Base64 without a `data:` prefix: the form references travel in. */
export const stripDataUrlPrefix = (value: string): string => value.replace(/^data:[^;]+;base64,/, "");

export const toDataUrl = (b64: string): string => `data:${detectImageMimeFromB64(b64) ?? "image/png"};base64,${b64}`;

/**
 * The bytes of the references the app holds for a node. A stored result is read from the library by the sha256 the ledger
 * recorded for it, and used only if the file still hashes to it.
 */
export async function resolveClientReferences(
  ctx: RuntimeContext, db: Database.Database, refs: readonly ReferenceInput[] | undefined, nodeId: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const ref of refs ?? []) {
    if (typeof ref === "string") { out.push(stripDataUrlPrefix(ref)); continue; }
    const found = findResultBySha256(db, ref.result);
    const file = found ? join(ctx.config.storage.generatedDir, found.filename) : null;
    const published = file ? await inspectPublished(file) : null;
    if (!found || !file || published?.sha256 !== ref.result) {
      throw new RequestBuildError(404, "REFERENCE_RESULT_NOT_FOUND", "A stored result named as a reference is not in the library any more", nodeId);
    }
    out.push((await readFile(file)).toString("base64"));
  }
  return out;
}

export interface ElementInput {
  readonly nodeId: string;
  readonly elementId: string | null;
  readonly name: string;
  readonly missing: boolean;
  readonly referencePaths?: unknown;
}

/**
 * Every element-reference node that feeds the target, walking upstream over every edge (element -> A -> B is caught when
 * B runs). Deduplicated by node id, in discovery order.
 */
export function collectElementInputs(workflow: Workflow, targetId: string): ElementInput[] {
  const byId = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const seen = new Set<string>();
  const found = new Map<string, ElementInput>();
  const queue = [targetId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of workflow.edges) {
      if (edge.to.node !== current) continue;
      const source = byId.get(edge.from.node);
      if (!source) continue;
      if (source.type === "element.reference") {
        if (!found.has(source.id)) {
          const params = source.params;
          const id = typeof params.elementId === "string" && params.elementId ? params.elementId : null;
          found.set(source.id, { nodeId: source.id, elementId: id, missing: params.missing === true,
            name: (typeof params.elementName === "string" && params.elementName) || id || "element",
            ...(params.referencePaths !== undefined ? { referencePaths: params.referencePaths } : {}) });
        }
      } else {
        queue.push(source.id);
      }
    }
  }
  return [...found.values()];
}

export interface ResolvedElement {
  readonly id: string;
  readonly name: string;
  readonly notes: string | null;
  readonly revision: unknown;
  /** Reference images, base64, in the element's order. An unreadable one is left out. */
  readonly images: readonly string[];
  /** Provenance of the photos that were shrunk to fit the reference limit: the sha256 of the stored bytes they came from. */
  readonly shrunk?: readonly { readonly from: string; readonly to: string }[] | undefined;
  readonly direct?: true;
}

function refFilenames(metadata: Record<string, unknown> | null): string[] {
  const refs = metadata?.refs;
  return Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0) : [];
}

/** An element's reference is a file of the library; a name that leaves the library is not read. */
async function readLibraryFile(ctx: RuntimeContext, name: string): Promise<string | null> {
  if (isAbsolute(name) || name.includes("\0") || name.split(/[\\/]/).includes("..")) return null;
  const root = resolve(ctx.config.storage.generatedDir);
  const path = resolve(root, name);
  if (!path.startsWith(root + sep)) return null;
  try {
    return (await readFile(path)).toString("base64");
  } catch {
    return null;
  }
}

/**
 * The elements the target reads, as they are now: the latest references and notes. A node whose element is missing or
 * deleted blocks the run (`ELEMENT_MISSING`, with the element's name).
 */
export async function resolveElements(ctx: RuntimeContext, inputs: readonly ElementInput[], nodeId: string): Promise<ResolvedElement[]> {
  const resolved: ResolvedElement[] = [];
  for (const input of inputs) {
    if (input.missing) throw new RequestBuildError(422, "ELEMENT_MISSING", input.name, nodeId);
    if (input.referencePaths !== undefined) {
      const paths = referencePathsOf(input.referencePaths);
      if (!paths) throw new RequestBuildError(400, "ELEMENT_REFERENCE_INVALID", input.name, nodeId);
      resolved.push(await resolveDirectElement(ctx, input, paths, nodeId));
      continue;
    }
    if (!input.elementId) continue;
    const asset = getElementById(input.elementId);
    if (!asset) throw new RequestBuildError(422, "ELEMENT_MISSING", input.name, nodeId);
    const images: string[] = [];
    const seen = new Set<string>();
    const shrunk: { from: string; to: string }[] = [];
    for (const file of refFilenames(asset.metadata)) {
      const b64 = await readLibraryFile(ctx, file);
      // The stored bytes decide what is a duplicate: the same photo twice is read once, whether or not it was shrunk.
      if (!b64 || seen.has(b64)) continue;
      seen.add(b64);
      let sent = b64;
      try {
        const result = await shrinkReferenceToLimit(b64, ctx.config.limits.maxRefB64Bytes);
        if (result.shrunk) { sent = result.b64; shrunk.push({ from: sha256Base64(b64), to: sha256Base64(result.b64) }); }
      } catch (error) {
        const failure = error as Error & { code?: string | undefined; status?: number | undefined };
        throw new RequestBuildError(failure.status ?? 400, failure.code ?? "RESOLVE_REFERENCE_FAILED", `${asset.name}: ${failure.message}`, nodeId);
      }
      if (!images.includes(sent)) images.push(sent);
    }
    resolved.push({ id: asset.id, name: asset.name, notes: asset.notes?.trim() ? asset.notes.trim() : null, revision: asset.updatedAt ?? asset.createdAt, images,
      ...(shrunk.length ? { shrunk } : {}) });
  }
  return resolved;
}

async function readGeneratedReference(ctx: RuntimeContext, name: string, label: string, nodeId: string): Promise<string> {
  const root = resolve(ctx.config.storage.generatedDir);
  let realRoot: string;
  let target: string;
  try {
    realRoot = await realpath(root);
    target = await realpath(join(root, name));
  } catch {
    throw new RequestBuildError(404, "ELEMENT_REFERENCE_FILE_MISSING", label + ": " + name, nodeId);
  }
  if (target !== realRoot && !target.startsWith(realRoot + sep)) {
    throw new RequestBuildError(400, "ELEMENT_REFERENCE_PATH_ESCAPED", label + ": " + name, nodeId);
  }
  try {
    const b64 = (await readFile(target)).toString("base64");
    if (!detectImageMimeFromB64(b64)) throw new RequestBuildError(400, "ELEMENT_REFERENCE_NOT_IMAGE", label + ": " + name, nodeId);
    return b64;
  } catch (error) {
    if (error instanceof RequestBuildError) throw error;
    throw new RequestBuildError(400, "ELEMENT_REFERENCE_READ_FAILED", label + ": " + name, nodeId);
  }
}

async function limitedImage(ctx: RuntimeContext, b64: string, label: string, nodeId: string): Promise<{ sent: string; shrunk: boolean; from: string; to: string }> {
  try {
    const result = await shrinkReferenceToLimit(b64, ctx.config.limits.maxRefB64Bytes);
    if (!result.shrunk) return { sent: b64, shrunk: false, from: "", to: "" };
    return { sent: result.b64, shrunk: true, from: sha256Base64(b64), to: sha256Base64(result.b64) };
  } catch (error) {
    const failure = error as Error & { code?: string | undefined; status?: number | undefined };
    throw new RequestBuildError(failure.status ?? 400, failure.code ?? "RESOLVE_REFERENCE_FAILED", label + ": " + failure.message, nodeId);
  }
}

async function resolveDirectElement(ctx: RuntimeContext, input: ElementInput, paths: readonly string[], nodeId: string): Promise<ResolvedElement> {
  const images: string[] = [];
  const seen = new Set<string>();
  const shrunk: { from: string; to: string }[] = [];
  for (const name of paths) {
    const b64 = await readGeneratedReference(ctx, name, input.name, nodeId);
    if (seen.has(b64)) continue;
    seen.add(b64);
    const limited = await limitedImage(ctx, b64, input.name, nodeId);
    if (!images.includes(limited.sent)) images.push(limited.sent);
    if (limited.shrunk) shrunk.push({ from: limited.from, to: limited.to });
  }
  return { id: input.nodeId, name: input.name, notes: null, revision: paths.join(","), images, direct: true,
    ...(shrunk.length ? { shrunk } : {}) };
}

/** Only STYLING_SLOT_INVALID is the caller's malformed data (400); the other codes are a well-formed node that may not run (422). */
export function stylingElementInputs(
  workflow: Workflow, imageNodeId: string, styling: WorkflowNode, collected: readonly ElementInput[], ownReferences: number, enabledMpwSteps: number,
): StylingSlotInput[] {
  const [problem] = stylingProblems(styling.params.slots);
  if (problem) throw new RequestBuildError(problem === "STYLING_SLOT_INVALID" ? 400 : 422, problem, "스타일링 노드의 사진 칸을 확인하세요. 사진 칸은 앱의 스타일링 노드나 workflow plan의 kind:styling 편집으로 채울 수 있습니다.", imageNodeId);
  // The styling node's photos are the only photos this image node reads: its own references, upstream elements and source/refs edges would shift the ordinals.
  // A switched-on MPW node rewrites the whole prompt, so the ordinal sentences the slots depend on would not be the ones sent.
  if (enabledMpwSteps > 0 || ownReferences > 0 || collected.length > 0 || workflow.edges.some((edge) => edge.to.node === imageNodeId && edge.to.port !== "prompt")) {
    throw new RequestBuildError(422, "STYLING_EXTRA_INPUTS", "스타일링 노드에 연결된 이미지 노드는 다른 참조 이미지나 켜진 MPW 노드를 거칠 수 없습니다.", imageNodeId);
  }
  if (staticPromptText(styling) !== composeStylingPrompt(styling.params.styling, styling.params.slots).trim()) {
    throw new RequestBuildError(422, "STYLING_PROMPT_STALE", "저장된 프롬프트가 옵션과 사진 칸의 현재 내용과 다릅니다. 프롬프트를 다시 맞추세요.", imageNodeId);
  }
  return stylingSlotInputs(styling.id, styling.params.slots);
}

/** After the request is built: nothing may sit before the slot photos, and each photo must have gone through as its own reference. */
export function checkStylingDelivery(
  base: Readonly<Record<string, unknown>>, references: readonly string[], inputs: readonly StylingSlotInput[], imageNodeId: string,
): void {
  if (base.parentNodeId != null || base.externalSrc !== undefined || base.extraParentNodeIds !== undefined) {
    throw new RequestBuildError(422, "STYLING_EXTRA_INPUTS", "스타일링 노드에 연결된 이미지 노드는 원본이나 부모 이미지를 받을 수 없습니다.", imageNodeId);
  }
  if (references.length !== inputs.reduce((n, input) => n + input.referencePaths.length, 0)) {
    throw new RequestBuildError(422, "STYLING_REFERENCE_SHIFTED", "같은 사진이 여러 칸에 들어 있어 참조 순서가 어긋납니다. 칸마다 다른 사진을 넣으세요.", imageNodeId);
  }
}
