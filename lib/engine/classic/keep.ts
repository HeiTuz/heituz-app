import { detectImageMimeFromB64 } from "../../refs.js";
import { imageFormatFromMime } from "../../routeHelpers.js";
import type { DispatchIo } from "../core.js";

/**
 * Right after the provider answers and before anything is done with the answer (a content check, a re-encode, a file
 * name), the returned bytes go to the recovery folder. What follows can throw - an opaque image where transparency was
 * asked for is refused, a description can fail to build - and none of it may cost an image that was paid for. The
 * description kept here is minimal and marked incomplete; the commit that follows replaces it with the real sidecar.
 */
export async function keepProviderBytes(io: DispatchIo, input: {
  readonly b64: string | undefined;
  readonly kind: "classic" | "edit";
  readonly requestId: string;
  readonly prompt: string;
  readonly provider: string;
  readonly model: string;
  readonly mime?: string | null | undefined;
  /**
   * The bytes are a provider answer that still has to be blended into the original (a selection edit). They are kept so they are not
   * lost, but the recovery pass must not publish them as the result: they are the whole picture, changed.
   */
  readonly selectionPending?: boolean | undefined;
}): Promise<void> {
  if (!input.b64) return;
  const ext = imageFormatFromMime(detectImageMimeFromB64(input.b64) ?? input.mime ?? "image/png");
  await io.keep({ b64: input.b64, ext, meta: { kind: input.kind, requestId: input.requestId, prompt: input.prompt, userPrompt: input.prompt,
    provider: input.provider, model: input.model, format: ext, createdAt: Date.now(), metaIncomplete: true,
    ...(input.selectionPending ? { selectionPending: true } : {}) } });
}
