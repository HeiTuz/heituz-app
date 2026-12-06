import { buildFilename } from "../../filename.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import { resolveGrokQualityModel } from "../../imageModels.js";
import { composerNegativePromptMeta } from "../../naiOptions.js";
import { imageFormatFromMime } from "../../routeHelpers.js";
import { sequenceStatus } from "../../multimodeHelpers.js";
import type { ExecutionImage, SequenceImageExecutionResult } from "../../providers/execution/types.js";
import type { ResultItem } from "../resultCommit.js";

/**
 * What /api/generate/multimode does with a sequence: one provider call returns several images, and they are all the
 * results of one attempt. Each image is published as it arrives (the first is the attempt's primary result, the others
 * its extras) and the attempt succeeds with whatever came back.
 *
 * Less than asked for is still a success. A sequence that ends early (fewer images than requested, or the stream cut
 * after some images) leaves nothing to look up again - there is no task to ask - and what arrived is the result; the
 * attempt records how it fell short (`MULTIMODE_PARTIAL`, `MULTIMODE_INTERRUPTED`) and the response says so. Only a call
 * that returned no image at all fails or stays in doubt, by what its error says.
 */

export interface MultimodeResultContext {
  readonly body: Record<string, unknown>;
  readonly version: string | undefined;
  readonly requestId: string;
  readonly prompt: string;
  readonly activeProvider: string;
  readonly imageModel: string;
  readonly imageToolModel: string | undefined;
  readonly quality: string;
  readonly effectiveSize: string;
  readonly moderation: string;
  readonly promptMode: "auto" | "direct";
  readonly composerPrompt: string | null;
  readonly composerInsertedPrompts: unknown;
  readonly webSearchEnabled: boolean;
  readonly refsCount: number;
  readonly appliedElementIds: readonly string[];
  readonly mime: string;
  readonly format: string;
  readonly maxImages: number;
  readonly sequenceId: string;
}

export interface SequenceImage {
  readonly index: number;
  readonly image: ExecutionImage;
}

const PROVIDER_REPORTS_MIME = new Set(["grok", "agy", "grok-api", "gemini-api", "atlascloud", "minimax", "nai"]);

function formatOf(c: MultimodeResultContext, image: ExecutionImage): { resultMime: string; resultFormat: string } {
  // nai reports its mime but is NOT forced to jpeg (c.format): forcing jpeg would flatten V5's straight_alpha transparency.
  if (!PROVIDER_REPORTS_MIME.has(c.activeProvider)) return { resultMime: c.mime, resultFormat: c.format };
  const resultMime = image.mime || detectImageMimeFromB64(image.b64) || c.mime;
  return { resultMime, resultFormat: imageFormatFromMime(resultMime) };
}

/** The images of a call in sequence order, each once: those delivered while it streamed and those in its final result. */
export function mergeSequence(received: ReadonlyMap<number, ExecutionImage>, value: SequenceImageExecutionResult | undefined): SequenceImage[] {
  const byIndex = new Map<number, ExecutionImage>(received);
  for (const [position, image] of (value?.images ?? []).entries()) {
    const index = value?.originalIndexes?.[position] ?? position;
    if (!byIndex.has(index) && image.b64) byIndex.set(index, image);
  }
  return [...byIndex.entries()].filter(([, image]) => Boolean(image.b64)).sort(([a], [b]) => a - b).map(([index, image]) => ({ index, image }));
}

export interface MultimodeItem {
  readonly index: number;
  readonly dataUrl: string;
  readonly revisedPrompt: string | null;
  readonly providerUrl: string | undefined;
  readonly createdAt: number;
}

function metaOf(c: MultimodeResultContext, sequence: SequenceImage, returned: number, resultFormat: string, createdAt: number,
  totals: { usage: Record<string, number> | null; webSearchCalls: number }): Record<string, unknown> {
  const { index, image } = sequence;
  const presetIds = Array.isArray(c.body.presetIds) && c.body.presetIds.length > 0 ? { presetIds: c.body.presetIds } : {};
  return {
    kind: "multimode-image", generationStrategy: "one-call-text-sequence", sequenceId: c.sequenceId, sequenceIndex: index + 1,
    sequenceTotalRequested: c.maxImages, sequenceTotalReturned: returned, sequenceStatus: sequenceStatus(returned, c.maxImages),
    stageLabel: String.fromCharCode(65 + index), requestId: c.requestId, prompt: c.prompt, userPrompt: c.prompt,
    revisedPrompt: image.revisedPrompt || null, promptMode: c.promptMode, composerPrompt: c.composerPrompt,
    composerInsertedPrompts: c.composerInsertedPrompts, ...composerNegativePromptMeta(c.activeProvider, c.body),
    quality: c.quality, size: c.effectiveSize, format: resultFormat, moderation: c.moderation,
    model: c.activeProvider === "grok" ? resolveGrokQualityModel(c.imageModel, c.quality) : c.imageModel,
    ...(c.imageToolModel ? { imageToolModel: c.imageToolModel } : {}), provider: c.activeProvider, createdAt,
    usage: totals.usage, webSearchCalls: totals.webSearchCalls, webSearchEnabled: c.webSearchEnabled, refsCount: c.refsCount,
    ...(image.providerUrl ? { providerUrl: image.providerUrl } : {}), ...presetIds,
    ...(c.appliedElementIds.length > 0 ? { elementIds: c.appliedElementIds } : {}),
  };
}

/** One image of the sequence as the library stores it and as the response carries it. `returned` is how many images the sidecar says came back. */
export function toMultimodeItem(
  c: MultimodeResultContext, sequence: SequenceImage, returned: number, totals: { usage: Record<string, number> | null; webSearchCalls: number },
): { result: ResultItem; item: MultimodeItem } {
  const { resultMime, resultFormat } = formatOf(c, sequence.image);
  const createdAt = Date.now();
  const fileName = buildFilename({ model: (c.activeProvider === "grok" || c.activeProvider === "grok-api") ? resolveGrokQualityModel(c.imageModel, c.quality) : c.imageModel,
    size: c.effectiveSize, createdAt, prompt: c.prompt, ext: resultFormat, index: sequence.index });
  const result: ResultItem = { b64: sequence.image.b64, ext: resultFormat, meta: metaOf(c, sequence, returned, resultFormat, createdAt, totals), fileName, version: c.version };
  const item: MultimodeItem = { index: sequence.index, dataUrl: `data:${resultMime};base64,${sequence.image.b64}`, revisedPrompt: sequence.image.revisedPrompt || null,
    providerUrl: sequence.image.providerUrl, createdAt };
  return { result, item };
}

/** How a sequence that ended with fewer images than asked for, or was cut off, is described on the attempt. */
export function sequenceNote(maxImages: number, returned: number, interrupted: unknown): { reasonCode: string; reason: string } | undefined {
  const message = interrupted instanceof Error ? interrupted.message : interrupted ? String(interrupted) : "";
  if (interrupted) return { reasonCode: "MULTIMODE_INTERRUPTED", reason: `The sequence ended early after ${returned} of ${maxImages} images: ${message}`.slice(0, 480) };
  return maxImages > returned ? { reasonCode: "MULTIMODE_PARTIAL", reason: `The provider returned ${returned} of ${maxImages} images` } : undefined;
}
