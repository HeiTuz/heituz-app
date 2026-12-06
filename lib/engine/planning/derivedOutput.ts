import type Database from "better-sqlite3";
import { z } from "zod";
import {
  isDerivedImageNodeType, isFlatPickFile, isPickNodeType, isSplitNodeType, pickIndexOf, pickUpstreamFromSplit, pickUpstreamOfWorkflow,
  type PickCandidate, type PickUpstream, type PickUpstreamState,
} from "../../../shared/index.js";
import { loadNodeB64, loadNodeMeta } from "../../nodeStore.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { readManifest, segmentSource } from "../../segments/storage.js";
import { sha256Base64 } from "../hash.js";
import { getRunByRequestId, listAttempts } from "../ledger.js";
import { generatedSourceFilename } from "../request/imageBody.js";
import { RequestBuildError } from "../request/references.js";
import { verifiedPickOutput } from "./pickOutput.js";
import type { RunSource } from "./source.js";

export interface VerifiedDerivedImage {
  readonly filename: string;
  readonly b64: string;
}

interface OutputClaim {
  readonly item: PickCandidate;
  readonly source: string;
  readonly requestId: string | null;
  readonly state: PickUpstreamState;
  readonly stem: string;
}

const splitFields = z.object({ source: z.object({ filename: z.string().min(1) }), pick: z.object({ filename: z.string() }).nullish() });
const layerRecord = z.object({ kind: z.literal("layer-decomposition"), requestId: z.string(), derivedFrom: z.string(), sequenceIndex: z.number(),
  layer: z.object({ role: z.enum(["base", "layer"]) }) });
const segmentRecord = z.object({ kind: z.literal("segment"), derivedFrom: z.string(), sourceHash: z.string().regex(/^[a-f0-9]{64}$/), segmentIndex: z.number() });

function claimOf(source: RunSource, nodeId: string): OutputClaim | null {
  const type = source.workflow.nodes.find((node) => node.id === nodeId)?.type;
  const dataOf = (id: string) => source.nodes.find((node) => node.id === id)?.data;
  const data = dataOf(nodeId);
  const filename = generatedSourceFilename(data?.imageUrl);
  if (!data || !isFlatPickFile(filename)) return null;
  const stem = filename.replace(/\.[^.]+$/, "");
  if (data.serverNodeId !== stem) return null;
  let upstream: PickUpstream | null;
  if (isPickNodeType(type)) {
    if (!verifiedPickOutput(source, nodeId)) return null;
    upstream = pickUpstreamOfWorkflow(source.workflow, dataOf, nodeId);
  } else if (isSplitNodeType(type)) {
    upstream = pickUpstreamFromSplit(nodeId, type, data.split);
  } else return null;
  if (!upstream) return null;
  const split = splitFields.safeParse(dataOf(upstream.nodeId)?.split);
  if (!split.success) return null;
  const index = isPickNodeType(type) ? pickIndexOf(data) : null;
  if (!isPickNodeType(type) && split.data.pick?.filename !== filename) return null;
  const item = upstream.candidates.find((entry) => entry.file === filename && (index === null || entry.index === index));
  return item ? { item, stem, source: split.data.source.filename, requestId: upstream.requestId, state: upstream.state } : null;
}

function matchesLayer(db: Database.Database, claim: OutputClaim, meta: unknown, sha256: string): boolean {
  const record = layerRecord.safeParse(meta);
  if (!record.success) return false;
  const { requestId, derivedFrom, sequenceIndex, layer } = record.data;
  // A definite failure drops the retry ID but keeps the earlier result and its original source.
  if (requestId !== claim.requestId && !(claim.state === "failed" && claim.requestId === null)) return false;
  if (derivedFrom !== claim.source || sequenceIndex !== claim.item.index || layer.role !== claim.item.role) return false;
  const run = getRunByRequestId(db, requestId);
  if (run?.plan.surface !== "layers") return false;
  const filename = claim.item.file;
  return listAttempts(db, { runId: run.id }).some((attempt) => attempt.status === "succeeded" && (
    (attempt.resultFilename === filename && attempt.resultSha256 === sha256)
    || attempt.extraResults.some((extra) => extra.filename === filename && extra.sha256 === sha256)
  ));
}

async function matchesSegment(root: string, claim: OutputClaim, meta: unknown, sha256: string): Promise<boolean> {
  const record = segmentRecord.safeParse(meta);
  if (!record.success || claim.requestId !== null) return false;
  const { sourceHash, derivedFrom, segmentIndex } = record.data;
  if (segmentIndex !== claim.item.index) return false;
  // A second filename with the same source bytes reuses the promoted file and its first sidecar.
  try {
    if (claim.source !== derivedFrom && (await segmentSource(root, claim.source)).hash !== sourceHash) return false;
    const manifest = await readManifest(root, sourceHash);
    const entry = manifest?.segments.find((segment) => segment.index === segmentIndex);
    return !!entry && claim.item.filename === `segments/${sourceHash}/${entry.file}`
      && (await segmentSource(root, claim.item.filename)).hash === sha256;
  } catch {
    return false;
  }
}

async function readClaim(ctx: RuntimeContext, db: Database.Database, claim: OutputClaim): Promise<VerifiedDerivedImage | null> {
  const filename = claim.item.file;
  const root = ctx.config.storage.generatedDir;
  const b64 = await loadNodeB64(ctx.rootDir, filename, root);
  const meta: unknown = await loadNodeMeta(ctx.rootDir, claim.stem, filename.slice(claim.stem.length + 1), root);
  const sha256 = sha256Base64(b64);
  const matches = claim.item.role === "segment" ? await matchesSegment(root, claim, meta, sha256) : matchesLayer(db, claim, meta, sha256);
  return matches ? { filename, b64 } : null;
}

export type ReadDerivedOutput = (nodeId: string, consumerId: string) => Promise<VerifiedDerivedImage | null>;

/** Checks the saved graph's claim against server records and keeps the exact bytes for this plan. */
export function derivedOutputReader(ctx: RuntimeContext, db: Database.Database, source: RunSource): ReadDerivedOutput {
  const verified = new Map<string, VerifiedDerivedImage>();
  const derived = new Set(source.workflow.nodes.filter((node) => isDerivedImageNodeType(node.type)).map((node) => node.id));
  return async (nodeId, consumerId) => {
    if (!derived.has(nodeId)) return null;
    const cached = verified.get(nodeId);
    if (cached) return cached;
    const claim = claimOf(source, nodeId);
    const image = claim ? await readClaim(ctx, db, claim) : null;
    if (!image) throw new RequestBuildError(400, "NODE_DERIVED_OUTPUT_UNVERIFIED", "연결된 분해 결과의 출처를 확인할 수 없습니다. 분해 노드를 다시 실행하고 결과를 고르세요.", consumerId);
    verified.set(nodeId, image);
    return image;
  };
}
