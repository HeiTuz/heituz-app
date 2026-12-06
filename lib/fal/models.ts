/**
 * The models of the fal lane, by the id the app's catalog uses, and which fal endpoint serves each one.
 *
 * The endpoint ids stay in this module. The UI and the ledger speak the catalog id; only the server side of the lane
 * (and, in P6, only `cloud/`) knows which fal endpoint it is, so fal's endpoint names and URLs never reach a client
 * (fal's terms on exposing its API).
 */

export const FAL_SEEDREAM55_MODEL = "seedream-5-5";
export const FAL_IMAGE_MODELS = [FAL_SEEDREAM55_MODEL] as const;
/** Default selection only: the one fal-lane model KIE serves (fal is retired); credit execution still requires an exact quote. */
export const FAL_DEFAULT_MODEL = FAL_SEEDREAM55_MODEL;
export type FalModelId = typeof FAL_IMAGE_MODELS[number];

interface FalModelSpec {
  readonly textToImage: string;
  readonly edit: string;
  /** How many input images the endpoint takes at most (the app's own cap is lower and wins). */
  readonly providerRefLimit: number;
}

const SPECS: Readonly<Record<FalModelId, FalModelSpec>> = {
  // Seedream 5.5: the edit endpoint takes up to 10 `image_urls`; the app never sends more, the cap below refuses first.
  [FAL_SEEDREAM55_MODEL]: { textToImage: "bytedance/seedream/v5.5/text-to-image", edit: "bytedance/seedream/v5.5/edit", providerRefLimit: 10 },
};

export function isFalModel(value: unknown): value is FalModelId {
  return typeof value === "string" && Object.hasOwn(SPECS, value);
}

export function falProviderRefLimit(model: FalModelId): number {
  return SPECS[model].providerRefLimit;
}

/** A request with any input image goes to the edit endpoint, one without goes to text-to-image. */
export function falEndpointFor(model: FalModelId, inputImageCount: number): string {
  return inputImageCount > 0 ? SPECS[model].edit : SPECS[model].textToImage;
}

const NAMESPACES: ReadonlySet<string> = new Set(["workflows", "comfy"]);

/**
 * The queue URLs of a request, built the way fal-js builds them (`{namespace/}{owner}/{alias}/requests/{id}`): the path
 * after the app is not part of them. Used only when the URLs fal answered with cannot be trusted; the answer's own URLs win.
 */
export function derivedQueueUrls(queueBase: string, endpointId: string, requestId: string): { statusUrl: string; responseUrl: string; cancelUrl: string } {
  const parts = endpointId.split("/");
  const appParts = NAMESPACES.has(parts[0] ?? "") ? parts.slice(0, 3) : parts.slice(0, 2);
  const root = `${queueBase.replace(/\/+$/, "")}/${appParts.join("/")}/requests/${encodeURIComponent(requestId)}`;
  return { statusUrl: `${root}/status`, responseUrl: root, cancelUrl: `${root}/cancel` };
}
