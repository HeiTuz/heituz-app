import { buildFilename } from "../../filename.js";
import { detectImageMimeFromB64 } from "../../refs.js";
import { resolveGrokQualityModel } from "../../imageModels.js";
import { verifyBufferAlpha } from "../../imageBackgroundParam.js";
import { decodeRawForAlpha } from "../../alphaDecode.js";
import { imageFormatFromMime } from "../../routeHelpers.js";
import { logWarn } from "../../logger.js";
import { alignResult, type MaskedEditAlignment } from "../../maskedEditAlign.js";
import { preserveOutsideMask } from "../../maskedEditComposite.js";
import type { SingleImageExecutionResult } from "../../providers/execution/types.js";
import type { ResultToCommit } from "../resultCommit.js";

/**
 * What /api/edit does with the provider's image: the format it is saved in, restoring the area a mask kept, the
 * transparency check that goes into the sidecar, and the sidecar itself. It runs inside the attempt's dispatch, so
 * everything about the file is decided when the engine commits it.
 */

export interface EditResultContext {
  readonly version: string | undefined;
  readonly requestId: string;
  readonly prompt: string;
  readonly activeProvider: string;
  readonly imageModel: string;
  readonly imageToolModel: string | undefined;
  readonly quality: string;
  readonly effectiveSize: string;
  readonly moderation: string;
  readonly reasoningEffort: string | undefined;
  readonly promptMode: "auto" | "direct";
  readonly webSearchEnabled: boolean;
  readonly preserveOutsideMask: boolean;
  readonly maskBuffer: Buffer | undefined;
  readonly sourceBuffer: Buffer | undefined;
  /**
   * A selection edit: the soft keep mask and the original it is blended onto, and what the sidecar records. Unlike a box mask
   * (a hint the provider may overstep) the blend is the contract here, so it always runs and a failed blend refuses the result.
   */
  readonly selection?: { readonly keepMask: Buffer; readonly source: Buffer; readonly record: Record<string, unknown> } | undefined;
}

const PROVIDER_REPORTS_MIME = new Set(["grok", "agy", "grok-api", "gemini-api", "atlascloud", "minimax", "nai"]);

export interface EditedImage {
  readonly commit: ResultToCommit;
  readonly dataUrl: string;
  readonly alphaVerified: boolean;
  readonly alphaReason: string | null;
  readonly revisedPrompt: string | null;
  readonly providerUrl: string | null;
  readonly createdAt: number;
  readonly usage: Record<string, number> | null;
  readonly webSearchCalls: number;
  /** How the result was placed on the original (selection edits only). */
  readonly alignment: MaskedEditAlignment | null;
}

async function alphaOf(buffer: Buffer): Promise<{ alphaVerified: boolean; alphaReason: string | null }> {
  // Semantic alpha verification: at least one pixel with alpha < 255. Never trust provider mime for transparency
  // claims (same doctrine as the generate path); a failed decode reports alphaVerified: false.
  try {
    const verdict = (await verifyBufferAlpha(buffer, decodeRawForAlpha)) as { hasAlpha: boolean; reason?: string };
    return verdict.hasAlpha === true ? { alphaVerified: true, alphaReason: null } : { alphaVerified: false, alphaReason: verdict.reason ?? "undetectable" };
  } catch {
    return { alphaVerified: false, alphaReason: "undetectable" };
  }
}

/** Masks are guidance for GPT Image models; restore the source wherever the mask is opaque so a masked edit cannot redraw the area the user kept. */
async function withMaskRestored(c: EditResultContext, provider: Buffer, format: "png" | "jpeg" | "webp"): Promise<{ buffer: Buffer; restored: boolean }> {
  if (!c.preserveOutsideMask || !c.maskBuffer || !c.sourceBuffer) return { buffer: provider, restored: false };
  // The provider call is already paid for, so a failed composite falls back to the provider bytes instead of discarding the result.
  try {
    return { buffer: await preserveOutsideMask({ mask: c.maskBuffer, source: c.sourceBuffer, result: provider, format }), restored: true };
  } catch (error) {
    logWarn("edit", "mask_preserve_failed", { requestId: c.requestId, errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
    return { buffer: provider, restored: false };
  }
}

/**
 * A selection edit blends the provider's picture onto the original through the soft mask, or it fails: a picture the blend could
 * not be applied to would have the whole image changed, which is not what was asked. The provider's bytes stay in the recovery
 * folder (the caller kept them first), the library gets nothing.
 */
async function blendSelection(c: EditResultContext, selection: NonNullable<EditResultContext["selection"]>, provider: Buffer, format: "png" | "jpeg" | "webp") {
  try {
    const alignment = await alignResult({ source: selection.source, result: provider, keepMask: selection.keepMask });
    const buffer = await preserveOutsideMask({ mask: selection.keepMask, source: selection.source, result: provider, format, mapping: alignment.mapping });
    return { buffer, alignment };
  } catch (error) {
    logWarn("edit", "selection_blend_failed", { requestId: c.requestId, errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
    throw Object.assign(new Error("The edited picture could not be blended back into the original, so it was not saved"),
      { outcome: "failed" as const, code: "SELECTION_COMPOSITE_FAILED", status: 502 });
  }
}

export async function toEditedImage(c: EditResultContext, value: SingleImageExecutionResult, startedAt: number): Promise<EditedImage> {
  if (!value.b64) throw Object.assign(new Error("Empty response (safety refusal)"), { outcome: "failed" as const, code: "EMPTY_RESPONSE", status: 502 });
  // A selection edit is saved as a PNG whatever the provider sent: the blend puts the original's pixels back outside the selection
  // (transparent ones included), and a lossy or alpha-less encoding of the blend would change them again.
  const reportsMime = !c.selection && PROVIDER_REPORTS_MIME.has(c.activeProvider);
  const mime = reportsMime ? (value.mime || detectImageMimeFromB64(value.b64) || "image/png") : "image/png";
  const ext = reportsMime ? imageFormatFromMime(mime) : "png";
  const providerBuffer = Buffer.from(value.b64, "base64");
  const blended = c.selection ? await blendSelection(c, c.selection, providerBuffer, ext) : null;
  const { buffer, restored } = blended ? { buffer: blended.buffer, restored: true } : await withMaskRestored(c, providerBuffer, ext);
  const alignment = blended?.alignment ?? null;
  const b64 = restored ? buffer.toString("base64") : value.b64;
  const createdAt = Date.now();
  const alpha = await alphaOf(buffer);
  const providerUrl = value.providerUrl ?? null;
  const meta = {
    prompt: c.prompt, userPrompt: c.prompt, revisedPrompt: value.revisedPrompt || null, promptMode: c.promptMode, quality: c.quality,
    size: c.effectiveSize, moderation: c.moderation, model: c.imageModel, ...(c.imageToolModel ? { imageToolModel: c.imageToolModel } : {}),
    reasoningEffort: c.reasoningEffort, elapsed: +((createdAt - startedAt) / 1000).toFixed(1), format: ext, provider: c.activeProvider,
    kind: "edit", requestId: c.requestId, createdAt, ...alpha, usage: value.usage || null, webSearchCalls: value.webSearchCalls,
    webSearchEnabled: c.webSearchEnabled, ...(providerUrl ? { providerUrl } : {}), ...(restored ? { maskOutsidePreserved: true } : {}),
    ...(c.selection ? { selection: { ...c.selection.record, alignment } } : {}),
  };
  const fileName = buildFilename({
    model: (c.activeProvider === "grok" || c.activeProvider === "grok-api") ? resolveGrokQualityModel(c.imageModel, c.quality) : (c.imageModel || c.activeProvider),
    size: c.effectiveSize, createdAt, prompt: c.prompt, ext,
  });
  return {
    commit: { b64, ext, meta, fileName, version: c.version, embedMetadata: false }, dataUrl: `data:${mime};base64,${b64}`, ...alpha,
    revisedPrompt: value.revisedPrompt || null, providerUrl, createdAt, usage: value.usage || null, webSearchCalls: value.webSearchCalls, alignment,
  };
}
