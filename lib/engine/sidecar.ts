/**
 * The description that is published beside a node result (its sidecar). It is built from plain values so that the run
 * that made the image and a later look-up of the same attempt (which has no prepared step, only the attempt's request
 * snapshot) write the same thing: the two differ only in the time fields.
 */

export interface SidecarSource {
  readonly nodeId: string | null;
  readonly parentNodeId: string | null;
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
  readonly requestId: string;
  readonly provider: string;
  readonly model: string;
  readonly imageToolModel: string | undefined;
  readonly reasoningEffort: string | undefined;
  readonly prompt: string;
  readonly generationPrompt: string;
  readonly promptMode: string;
  readonly quality: string;
  readonly size: string;
  readonly moderation: string;
  readonly webSearchEnabled: boolean;
  readonly contextMode: string;
  readonly searchMode: string;
  /** "edit" when the step had a source image, else "generate". */
  readonly kind: "edit" | "generate";
  readonly elementIds: readonly string[];
  readonly elementRevisions: unknown;
  readonly refsCount: number;
}

export interface SidecarFacts {
  readonly revisedPrompt: string | null;
  readonly resultFormat: string;
  readonly elapsed: number;
  readonly usage: unknown;
  readonly webSearchCalls: number;
}

/** The lane-specific blocks a sidecar carries under the lane's own name (`kie`, `fal`). */
export type SidecarLaneBlocks = Readonly<Record<string, unknown>>;

export function sidecarMetaOf(src: SidecarSource, facts: SidecarFacts, run: Record<string, unknown>, lane: SidecarLaneBlocks = {}): Record<string, unknown> {
  const now = Date.now();
  return {
    run,
    nodeId: src.nodeId, parentNodeId: src.parentNodeId, sessionId: src.sessionId, clientNodeId: src.clientNodeId,
    prompt: src.prompt, userPrompt: src.prompt, actualPrompt: src.generationPrompt, ...lane,
    revisedPrompt: facts.revisedPrompt, promptMode: src.promptMode,
    options: { quality: src.quality, size: src.size, format: facts.resultFormat, moderation: src.moderation },
    model: src.model, ...(src.imageToolModel ? { imageToolModel: src.imageToolModel } : {}),
    reasoningEffort: src.reasoningEffort, createdAt: now, createdAtIso: new Date(now).toISOString(), elapsed: facts.elapsed,
    usage: facts.usage || null, webSearchCalls: facts.webSearchCalls, webSearchEnabled: src.webSearchEnabled,
    ...(src.elementIds.length ? { elementIds: src.elementIds, elementRevisions: src.elementRevisions } : {}),
    contextMode: src.contextMode, searchMode: src.searchMode, provider: src.provider, kind: src.kind,
    requestId: src.requestId, refsCount: src.refsCount, quality: src.quality, size: src.size,
    format: facts.resultFormat, moderation: src.moderation,
  };
}
