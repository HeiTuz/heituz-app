import { readOracleKieGrant } from "../cloud/kieCompletedArtifact.js";
import { config } from "../../config.js";
import { getProvider } from "../providers/registry.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { fileDownload } from "./directPort.js";
import { logEvent } from "../logger.js";
import { compressReferenceB64ForOAuth } from "../referenceImageCompress.js";
import { creditSupplierPort } from "../cloud/creditSupplier.js";
import { KIE_FILE_HOST, kieImagePort } from "../cloud/kieImagePort.js";
import { KIE_CREDIT_MODELS } from "../cloud/kieTask.js";
import type { FalSettings } from "./collect.js";
import { FalError, type FalQueuePort } from "./types.js";
import { cloudFalAvailable, isProductBuild, productBoundaryError } from "../productBoundary.js";

/** The lane's wiring from the runtime context: which port, with which key, and the numbers that shape its waits. */

type FalContext = Pick<RuntimeContext, "distribution" | "cloudSession" | "cloudPort" | "falPort" | "falDownloadImage" | "falPollDelayMs" | "falNow" | "kieApiKey" | "kieFetch">;

export function falConfigured(ctx: Pick<RuntimeContext, "distribution" | "cloudSession" | "cloudPort" | "falPort" | "kieApiKey">): boolean {
  if (isProductBuild(ctx)) return cloudFalAvailable(ctx);
  if (cloudFalAvailable(ctx)) return true;
  return Boolean(ctx.falPort) || Boolean(ctx.kieApiKey?.trim());
}

/** fal is retired: a lane model runs only where KIE takes it. */
export function falModelRoutable(model: string): boolean {
  return KIE_CREDIT_MODELS.has(model);
}

export function resolveFalPort(ctx: FalContext): FalQueuePort {
  if (cloudFalAvailable(ctx) && ctx.cloudPort) return ctx.cloudPort;
  if (isProductBuild(ctx)) throw productBoundaryError({
    status: 409, code: "PRODUCT_CREDIT_UNAVAILABLE", message: "HeiTuz cloud sign-in is required for credits.",
  });
  if (ctx.falPort) return ctx.falPort;
  if (ctx.kieApiKey?.trim()) return developmentKiePort(ctx.kieApiKey, ctx);
  throw new FalError("FAL_NOT_CONFIGURED", "fal API key missing", { outcome: "failed" });
}

// kieTaskOf follows the cloud job contract (shared/cloud/jobs.ts), whose per-image limit is 1,000,000 base64 characters.
const CLOUD_REFERENCE_MAX_B64 = 1_000_000;

/** Shrinks an oversized reference to the cloud limit so kieTaskOf accepts it. Never throws: a throw would be classed as an unknown submission. */
async function withinCloudReferenceLimit(payload: unknown): Promise<unknown> {
  try {
    const urls = (payload as { image_urls?: unknown } | null)?.image_urls;
    if (!Array.isArray(urls)) return payload;
    const image_urls = await Promise.all(urls.map(async (uri: string) => {
      const b64 = uri.slice(uri.indexOf(",") + 1);
      if (b64.length <= CLOUD_REFERENCE_MAX_B64) return uri;
      return `data:image/jpeg;base64,${(await compressReferenceB64ForOAuth(b64, { maxB64Bytes: CLOUD_REFERENCE_MAX_B64 })).b64}`;
    }));
    return { ...(payload as object), image_urls };
  } catch { return payload; }
}

// Signed out in a development build: every request goes to KIE with the development key. There is no fal fallback: a request outside the KIE table
// is refused by kie.submit before anything is sent, and a past fal ref is parked (unknown), never looked up at fal. The quote does not know the supplier (fal table).
function developmentKiePort(apiKey: string, ctx: FalContext): FalQueuePort {
  const fetch = ctx.kieFetch ?? globalThis.fetch;
  const download = fileDownload({ fileHost: KIE_FILE_HOST, downloadImage: ctx.falDownloadImage });
  const kie = kieImagePort({ apiKey, fetch, download, ...(config.fal.oracleKieCollector ? { readGrant: readOracleKieGrant } : {}) });
  const notAtFal = async (): Promise<never> => { throw new FalError("FAL_LOOKUP_UNAVAILABLE", "The fal lane is retired; this request is not looked up there", { outcome: "unknown" }); };
  return {
    ...creditSupplierPort({ fal: { submit: notAtFal, status: notAtFal, result: notAtFal, cancel: notAtFal, download }, kie }, "kie-first"),
    async submit(input) {
      logEvent("fal", "development_kie_submit", { attemptId: input.attemptId, endpointId: input.endpointId });
      return kie.submit({ ...input, payload: await withinCloudReferenceLimit(input.payload) });
    },
  };
}

/** How long one run or look-up waits for fal. */
export function falTimeoutOf(ctx: Pick<RuntimeContext, "falTimeoutMs">): number {
  return ctx.falTimeoutMs ?? getProvider("fal").limits.timeoutMs;
}

export function falSettingsOf(ctx: Pick<RuntimeContext, "falPollDelayMs" | "falNow">): FalSettings {
  const { fal } = config;
  return { pollInitialMs: fal.pollInitialMs, pollMaxMs: fal.pollMaxMs, pollDelayMs: ctx.falPollDelayMs,
    lookupAttempts: fal.lookupAttempts, lookupRetryDelayMs: ctx.falPollDelayMs === 0 ? 0 : fal.lookupRetryDelayMs,
    expiryGraceMs: fal.expiryGraceMs, recordRetentionMs: fal.recordRetentionMs, now: ctx.falNow ?? Date.now };
}
