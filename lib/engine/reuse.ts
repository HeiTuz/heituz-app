import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { ReuseCandidate } from "../../shared/index.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { dataUrlFromB64 } from "../routeHelpers.js";
import type { PreparedNodeStep } from "./nodeStepPrepare.js";

/**
 * The `done` payload for a step that took an earlier result instead of dispatching. It is
 * built from the earlier result's own sidecar, so what the client sees is what was recorded
 * when that image was made, with `reused: true` and the new request id.
 */
export async function reusedDonePayload(
  ctx: RuntimeContext, candidate: ReuseCandidate, step: PreparedNodeStep, identity: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const dir = ctx.config.storage.generatedDir;
  const sidecar = JSON.parse(await readFile(join(dir, `${candidate.resultFilename}.json`), "utf8").catch(() => "{}")) as Record<string, unknown>;
  const bytes = await readFile(join(dir, candidate.resultFilename));
  const format = typeof sidecar.format === "string" ? sidecar.format : candidate.resultFilename.split(".").pop() ?? "png";
  return {
    actualPrompt: sidecar.actualPrompt ?? step.generationPrompt, quality: sidecar.quality ?? step.quality,
    nodeId: candidate.resultNodeId, parentNodeId: step.parentNodeId, requestId: step.requestId,
    image: dataUrlFromB64(format, bytes.toString("base64")), filename: candidate.resultFilename,
    url: `/generated/${candidate.resultFilename}`, elapsed: 0, usage: null, webSearchCalls: 0,
    webSearchEnabled: step.webSearchEnabled, provider: sidecar.provider ?? step.provider, model: sidecar.model ?? step.model,
    ...(sidecar.imageToolModel ? { imageToolModel: sidecar.imageToolModel } : {}), reasoningEffort: sidecar.reasoningEffort ?? step.reasoningEffort,
    size: sidecar.size ?? step.size, format, moderation: sidecar.moderation ?? step.moderation, refsCount: step.reportedReferenceCount,
    contextMode: step.contextMode, searchMode: step.searchMode, warnings: [], revisedPrompt: sidecar.revisedPrompt ?? null,
    promptMode: step.promptMode, reused: true, reusedFromAttemptId: candidate.attemptId, ...identity,
  };
}
