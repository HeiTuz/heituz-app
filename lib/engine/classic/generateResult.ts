import { buildFilename } from "../../filename.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import { resolveGrokQualityModel } from "../../imageModels.js";
import { composerNegativePromptMeta } from "../../naiOptions.js";
import { kieTaskMeta } from "../../kie/recoveryStore.js";
import { verifyBufferAlpha, makeTransparentResultError } from "../../imageBackgroundParam.js";
import { decodeRawForAlpha } from "../../alphaDecode.js";
import { imageFormatFromMime } from "../../routeHelpers.js";
import { logEvent } from "../../logger.js";
import type { SingleImageExecutionResult } from "../../providers/execution/types.js";
import type { ResultToCommit } from "../resultCommit.js";

/**
 * What /api/generate does with one image once the provider has returned it: the format it is saved in, the sidecar that
 * describes it and the name it gets. It runs inside the attempt's dispatch, so by the time the engine commits the result
 * everything about the file is decided; the commit only publishes it.
 */

export interface GenerateResultContext {
  readonly body: Record<string, unknown>;
  readonly version: string | undefined;
  readonly requestId: string;
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
  readonly prompt: string;
  readonly generationPrompt: string;
  readonly activeProvider: string;
  readonly imageModel: string;
  readonly imageToolModel: string | undefined;
  readonly quality: string;
  readonly effectiveSize: string;
  readonly moderation: string;
  readonly reasoningEffort: string | undefined;
  readonly promptMode: "auto" | "direct";
  readonly composerPrompt: string | null;
  readonly composerInsertedPrompts: unknown;
  readonly webSearchEnabled: boolean;
  readonly providerRefCount: number;
  readonly backgroundPreset: string | null | undefined;
  readonly backgroundParams: { background: string; outputFormat?: string | undefined } | null;
  /** The mime and format the lane saves in when the provider names none. */
  readonly mime: string;
  readonly effectiveFormat: string;
  readonly elements: {
    readonly applied: readonly string[];
    readonly dropped: ReadonlyArray<{ path: string; reason: string; elementId?: string }>;
    readonly readFailures: ReadonlyArray<{ path: string; elementId?: string }>;
  };
}

const PROVIDER_REPORTS_MIME = new Set(["oauth", "grok", "agy", "grok-api", "gemini-api", "atlascloud", "minimax", "nai", "comfy"]);

export interface GeneratedImage {
  readonly commit: ResultToCommit;
  /** The image as the response carries it. */
  readonly dataUrl: string;
  readonly revisedPrompt: string | null;
  readonly providerUrl: string | undefined;
  readonly createdAt: number;
  readonly retryMeta: Record<string, unknown> | null;
  readonly usage: Record<string, number> | null;
  readonly webSearchCalls: number;
}

function resultFormatOf(c: GenerateResultContext, value: SingleImageExecutionResult & { mime?: string }): { resultMime: string; resultFormat: string } {
  // When alpha was requested, trust the BYTES, never a provider-supplied Content-Type: a transparent PNG labelled
  // "image/jpeg" would otherwise be re-encoded to JPEG by the metadata embed and lose its alpha channel.
  if (c.backgroundParams) {
    const resultMime = detectImageMimeFromB64(value.b64) || c.mime;
    return { resultMime, resultFormat: imageFormatFromMime(resultMime) };
  }
  if (PROVIDER_REPORTS_MIME.has(c.activeProvider)) {
    const resultMime = value.mime || detectImageMimeFromB64(value.b64) || c.mime;
    return { resultMime, resultFormat: imageFormatFromMime(resultMime) };
  }
  return { resultMime: c.mime, resultFormat: c.effectiveFormat };
}

function retryMetaOf(value: SingleImageExecutionResult): Record<string, unknown> | null {
  if (!value.retryKind) return null;
  return {
    retryKind: value.retryKind, initialEventCount: value.initialEventCount ?? null, initialEventTypes: value.initialEventTypes || null,
    hadReferences: value.hadReferences ?? null, referencesDroppedOnRetry: value.referencesDroppedOnRetry ?? null,
    developerPromptDroppedOnRetry: value.developerPromptDroppedOnRetry ?? null, webSearchDroppedOnRetry: value.webSearchDroppedOnRetry ?? null,
  };
}

function comfyMetaOf(c: GenerateResultContext, value: SingleImageExecutionResult): Record<string, unknown> {
  // Paired on purpose: a ComfyUI prompt_id is instance-local, so asking a second instance about an id from the first
  // returns "not found" and reads as a job that vanished.
  if (c.activeProvider !== "comfy" || typeof value.promptId !== "string") return {};
  return { comfyPromptId: value.promptId, comfyOrigin: typeof value.origin === "string" ? value.origin : undefined,
    comfyWorkflow: typeof value.effectiveModel === "string" ? value.effectiveModel : undefined };
}

async function metaOf(c: GenerateResultContext, value: SingleImageExecutionResult, resultFormat: string, createdAt: number, elapsed: number): Promise<Record<string, unknown>> {
  const grok = c.activeProvider === "grok";
  const presetIds = Array.isArray(c.body.presetIds) && c.body.presetIds.length > 0 ? { presetIds: c.body.presetIds } : {};
  return {
    kind: "classic", requestId: c.requestId, sessionId: c.sessionId, clientNodeId: c.clientNodeId, prompt: c.prompt, userPrompt: c.prompt,
    ...(c.activeProvider === "kie" ? { actualPrompt: c.generationPrompt, kie: await kieTaskMeta(c.requestId) } : {}),
    revisedPrompt: value.revisedPrompt || null, promptMode: c.promptMode, composerPrompt: c.composerPrompt,
    composerInsertedPrompts: c.composerInsertedPrompts, ...composerNegativePromptMeta(c.activeProvider, c.body),
    quality: c.quality, size: c.effectiveSize, format: resultFormat, moderation: c.moderation,
    model: grok ? resolveGrokQualityModel(c.imageModel, c.quality) : c.imageModel,
    ...(c.imageToolModel ? { imageToolModel: c.imageToolModel } : {}), reasoningEffort: c.reasoningEffort, provider: c.activeProvider, createdAt,
    ...(typeof value.providerUrl === "string" ? { providerUrl: value.providerUrl } : {}),
    usage: value.usage || null, webSearchCalls: value.webSearchCalls || 0, webSearchEnabled: c.webSearchEnabled, refsCount: c.providerRefCount,
    ...(c.backgroundPreset ? { backgroundPreset: c.backgroundPreset } : {}), ...comfyMetaOf(c, value), ...presetIds,
    ...(c.elements.applied.length > 0 ? { elementIds: c.elements.applied } : {}),
    ...(c.elements.dropped.length > 0 ? { droppedRefs: c.elements.dropped } : {}),
    ...(c.elements.readFailures.length > 0 ? { refReadFailures: c.elements.readFailures } : {}), elapsed,
  };
}

/** An opaque image where transparency was asked for is a content verdict on a finished call: it fails, and is not stored as a cutout. */
async function assertAlphaIfRequested(c: GenerateResultContext, b64: string): Promise<void> {
  if (!c.backgroundParams) return;
  const verdict = await verifyBufferAlpha(Buffer.from(b64, "base64"), decodeRawForAlpha);
  if (verdict.hasAlpha === false) {
    logEvent("generate", "transparent_result_opaque", { requestId: c.requestId, provider: c.activeProvider, reason: verdict.reason });
    throw Object.assign(makeTransparentResultError(c.activeProvider, verdict.reason), { outcome: "failed" as const });
  }
}

/** Describes one provider result for publication. Throws a definite failure when the provider answered with nothing usable. */
export async function toGeneratedImage(c: GenerateResultContext, value: SingleImageExecutionResult, ordinal: number, startedAt: number): Promise<GeneratedImage> {
  if (!value.b64) {
    throw Object.assign(new Error("All generation attempts failed"), { status: 500, code: "GENERATE_ALL_FAILED", outcome: "failed" as const });
  }
  await assertAlphaIfRequested(c, value.b64);
  const { resultMime, resultFormat } = resultFormatOf(c, value as SingleImageExecutionResult & { mime?: string });
  const createdAt = Date.now();
  const elapsed = +((createdAt - startedAt) / 1000).toFixed(1);
  const fileName = buildFilename({ model: (c.activeProvider === "grok" || c.activeProvider === "grok-api") ? resolveGrokQualityModel(c.imageModel, c.quality) : c.imageModel,
    size: c.effectiveSize, createdAt, prompt: c.prompt, ext: resultFormat, index: ordinal });
  const meta = await metaOf(c, value, resultFormat, createdAt, elapsed);
  const providerUrl = typeof value.providerUrl === "string" ? value.providerUrl : undefined;
  return {
    commit: { b64: value.b64, ext: resultFormat, meta, fileName, version: c.version },
    dataUrl: `data:${resultMime};base64,${value.b64}`, revisedPrompt: value.revisedPrompt || null, providerUrl, createdAt, retryMeta: retryMetaOf(value),
    usage: value.usage || null, webSearchCalls: typeof value.webSearchCalls === "number" ? value.webSearchCalls : 0,
  };
}
