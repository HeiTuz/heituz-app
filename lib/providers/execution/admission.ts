import type { RuntimeContext } from "../../runtimeContext.js";
import { getProviderSurfaceSupport } from "../derive.js";
import { loadGrokCredentials } from "../../xaiAuth.js";
import { modelMaxReferences } from "../../modelCapabilities.js";
import { falConfigured } from "../../fal/runtime.js";
import type { CoreProviderId } from "../registry.js";
import type { ProviderSurface } from "../types.js";
import type { ExecutionSurface } from "./types.js";

type AdmissionFailure = {
  status: 400 | 401;
  code: "GROK_API_KEY_MISSING" | "GROK_AUTH_REQUIRED" | "NAI_REF_UNSUPPORTED" | "KIE_NOT_CONFIGURED" | "FAL_NOT_CONFIGURED"
    | "TOO_MANY_INPUT_IMAGES";
  message: string;
};

/**
 * Both Grok lanes are admitted the same way: the api-key lane needs XAI_API_KEY, and the
 * OAuth lane needs a stored xAI session. loadGrokCredentials is synchronous and never
 * throws, so this stays a cheap presence check — expiry and refresh belong to
 * resolveGrokCredential at the actual request.
 */
function directKeyFailure(ctx: RuntimeContext, provider: CoreProviderId): AdmissionFailure | null {
  if (provider === "grok-api") {
    if (typeof ctx.xaiApiKey === "string" && ctx.xaiApiKey.trim()) return null;
    return { status: 401, code: "GROK_API_KEY_MISSING",
      message: "Grok API key is required for grok-api image generation" };
  }
  if (provider === "grok") {
    if (loadGrokCredentials(ctx.grokAuthConfigDir)) return null;
    return { status: 401, code: "GROK_AUTH_REQUIRED",
      message: "Grok login required. Run: heituz grok login" };
  }
  return null;
}

interface AdmissionInput {
  provider: CoreProviderId; surface: ExecutionSurface;
  model?: string;
  /** Reference images only; the edit source is `hasSource`. */
  referenceCount: number;
  /** An edit source rides along with the references. */
  hasSource?: boolean;
  /** GPT `guide` mask mode: the mask goes upstream as one more input image. */
  hasMaskGuide?: boolean;
}

/**
 * `referenceLimits.edit` counts every image the upstream receives, so the edit source and a GPT `guide` mask each take one of
 * the lane's input slots. A request over the limit is refused here, before a POST, and never trimmed on the way out.
 */
function inputImageFailure(ctx: RuntimeContext, input: AdmissionInput): AdmissionFailure | null {
  const room = modelMaxReferences({ provider: input.provider, model: input.model, hasSource: input.hasSource === true, maxRefCount: ctx.config.limits.maxRefCount });
  if (room === undefined) return null;
  const allowed = Math.max(0, room - Number(input.hasMaskGuide === true));
  if (input.referenceCount <= allowed) return null;
  return { status: 400, code: "TOO_MANY_INPUT_IMAGES",
    message: `Too many input images: ${input.provider} takes at most ${allowed} reference image(s) with this request, got ${input.referenceCount}.` };
}

export function checkImageExecutionAdmission(ctx: RuntimeContext, input: AdmissionInput): AdmissionFailure | null {
  if (input.provider === "kie" && !ctx.kieApiKey?.trim()) return { status: 401, code: "KIE_NOT_CONFIGURED",
    message: "KIE server API key missing" };
  if (input.provider === "fal" && !falConfigured(ctx)) return { status: 401, code: "FAL_NOT_CONFIGURED", message: "fal API key missing" };
  const missingKey = directKeyFailure(ctx, input.provider);
  if (missingKey) return missingKey;
  const surface: ProviderSurface = input.surface === "classic" ? "generate" : input.surface;
  if (input.provider === "nai" && surface === "multimode" && input.referenceCount > 0
    && getProviderSurfaceSupport(input.provider, surface)?.references === false) {
    return { status: 400, code: "NAI_REF_UNSUPPORTED",
      message: "NovelAI image generation does not accept reference images yet" };
  }
  return inputImageFailure(ctx, input);
}

/** Recheck mutable direct credentials without changing the provider or captured key. */
export function assertDirectGrokKey(ctx: RuntimeContext, provider: CoreProviderId): void {
  const failure = directKeyFailure(ctx, provider);
  if (failure) throw Object.assign(new Error(failure.message), { status: failure.status, code: failure.code });
}
