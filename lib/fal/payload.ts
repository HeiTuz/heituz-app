import { compressReferenceB64ForOAuth } from "../referenceImageCompress.js";
import { detectImageMimeFromB64 } from "../refs.js";
import { hashCanonical, sha256Text } from "../engine/hash.js";
import { FalError } from "./types.js";
import { falEndpointFor, falProviderRefLimit, type FalModelId } from "./models.js";
import { falSizeForModel, seedreamImageSize } from "./size.js";

/**
 * The body of one fal request, built from the node step. Everything that changes what is billed is stated outright
 * (quality, the number of images, the model's optional extras); fal's defaults are never relied on. Not sent: `sync_mode`
 * (the result would only exist in the response, which the app may lose), `enable_safety_checker`, and a webhook.
 */

export interface FalImageInput {
  readonly b64: string;
  readonly mime?: string | null | undefined;
}

export interface FalRequestInput {
  readonly model: FalModelId;
  readonly size: string;
  readonly quality: string;
  readonly format: string;
  readonly prompt: string;
  /** The edit source first, the references after it. */
  readonly images: readonly FalImageInput[];
  readonly referenceMaxB64Bytes: number;
  readonly maxBodyBytes: number;
}

export interface FalRequestPlan {
  readonly endpointId: string;
  readonly payload: Record<string, unknown>;
  /** Names the request without holding its images: a data URI is replaced by the hash of its content. */
  readonly fingerprint: string;
  readonly bodyBytes: number;
}

async function toDataUri(image: FalImageInput, maxB64Bytes: number): Promise<string> {
  const detected = detectImageMimeFromB64(image.b64) ?? image.mime ?? "image/png";
  const compressed = await compressReferenceB64ForOAuth(image.b64, { maxB64Bytes });
  return `data:${compressed.compressed ? "image/jpeg" : detected};base64,${compressed.b64}`;
}

function sizeFields(model: FalModelId, size: string): Record<string, unknown> {
  const parsed = falSizeForModel(model, size);
  if (!parsed) throw new FalError("FAL_INPUT_UNSUPPORTED", "The size is not one the fal lane offers", { outcome: "failed" });
  if (parsed.tier === "4K") throw new FalError("FAL_INPUT_UNSUPPORTED", "This model has no 4K tier", { outcome: "failed" });
  return { image_size: seedreamImageSize(parsed.ratio, parsed.tier) };
}

/** The payload with each data URI replaced by "sha256:<hex>", so the fingerprint is stable and small. */
function fingerprintOf(endpointId: string, payload: Record<string, unknown>): string {
  const urls = Array.isArray(payload.image_urls) ? (payload.image_urls as string[]).map((uri) => `sha256:${sha256Text(uri)}`) : undefined;
  return hashCanonical({ endpointId, payload: urls ? { ...payload, image_urls: urls } : payload });
}

export async function buildFalRequest(input: FalRequestInput): Promise<FalRequestPlan> {
  if (input.images.length > falProviderRefLimit(input.model)) {
    throw new FalError("FAL_INPUT_UNSUPPORTED", "More input images than the model takes", { outcome: "failed" });
  }
  if (input.format !== "png" && input.format !== "jpeg") {
    throw new FalError("FAL_INPUT_UNSUPPORTED", "Seedream takes only PNG or JPEG", { outcome: "failed" });
  }
  const endpointId = falEndpointFor(input.model, input.images.length);
  const uris = await Promise.all(input.images.map((image) => toDataUri(image, input.referenceMaxB64Bytes)));
  const payload: Record<string, unknown> = {
    prompt: input.prompt, ...sizeFields(input.model, input.size),
    // Seedream 5.5 has no prompt-enhancement field. `background` stays at fal's `auto` and the visible watermark is not asked for.
    num_images: 1, output_format: input.format, ...(uris.length ? { image_urls: uris } : {}),
  };
  const bodyBytes = Buffer.byteLength(JSON.stringify(payload));
  if (bodyBytes > input.maxBodyBytes) {
    throw new FalError("FAL_REQUEST_TOO_LARGE", `The request body is ${bodyBytes} bytes, over the ${input.maxBodyBytes} limit`, { outcome: "failed" });
  }
  return { endpointId, payload, fingerprint: fingerprintOf(endpointId, payload), bodyBytes };
}
