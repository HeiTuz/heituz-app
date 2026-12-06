import { config } from "../../config.js";
import { falProviderRefLimit, isFalModel } from "./models.js";

/** What the fal lane cannot take, decided before anything is sent (a request that fails here was never sent). */

export interface FalInputProblem {
  readonly code: string;
  readonly message: string;
}

/**
 * @param images base64 of every image the request would carry (the edit source, then the references that are sent)
 * @param count the `n` of the request body, when it had one
 */
export function falInputProblem(input: { model: string; count: unknown; images: readonly string[] }): FalInputProblem | null {
  if (input.count !== undefined && input.count !== 1) {
    return { code: "FAL_COUNT_UNSUPPORTED", message: "The fal lane makes one image per request" };
  }
  if (!isFalModel(input.model)) return { code: "FAL_MODEL_INVALID", message: "Unsupported fal model" };
  if (input.images.length > falProviderRefLimit(input.model)) {
    return { code: "FAL_REF_TOO_MANY", message: `This fal model takes at most ${falProviderRefLimit(input.model)} input images` };
  }
  // Each image is re-encoded below referenceMaxB64Bytes before it is sent, so this is the most the body can hold.
  const ceiling = input.images.reduce((sum, b64) => sum + Math.min(b64.length, config.fal.referenceMaxB64Bytes), 0);
  if (ceiling > config.fal.maxBodyBytes) {
    return { code: "FAL_REQUEST_TOO_LARGE", message: "The input images are too large for one fal request" };
  }
  return null;
}
