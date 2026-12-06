/**
 * Switches for the image-lane upgrades.
 *
 * Every new switch is read here (env `IMGGEN2_IMAGE_LANE_*`, then `imageLane` in config.json)
 * so config.ts only carries `imageLane: readImageLaneConfig(env, fileCfg)`. Each switch
 * defaults to off (`maskField` to its `guide` value, `partialImages` to 0).
 *
 * MUST stay a leaf module: no imports from config, routes, or adapters.
 */

export interface ImageLaneConfig {
  /** S5: ask xAI for `b64_json` and skip the artifact download. Off until live check C6 passes. */
  readonly grokB64: boolean;
  /** S7: send `output_compression` on GPT renders in jpeg/webp. Off until live check C2 passes. */
  readonly outputCompression: boolean;
  /** S8: how a GPT edit mask goes upstream. `guide` is one more input image; `native` is the render form's `mask` field. Stays `guide` until live check C3 passes. */
  readonly maskField: "guide" | "native";
  /** S9: partial frames asked of a GPT render that has a listener (0 = off, 1-3 = `partial_images`). Off until live check C4 passes. */
  readonly partialImages: 0 | 1 | 2 | 3;
  /** S10b: one request with `n: k` for k images of the same prompt (Grok classic, GPT Direct) instead of k requests. Off until live checks C5 (GPT) and C8 (Grok) pass. */
  readonly batchN: boolean;
}

function pickSwitch(envVal: string | undefined, fileVal: unknown, fallback: boolean): boolean {
  const value = envVal !== undefined && envVal !== "" ? envVal : fileVal;
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  const text = String(value).toLowerCase();
  return text === "1" || text === "true" || text === "yes";
}

function pickMaskField(envVal: string | undefined, fileVal: unknown): "guide" | "native" {
  const value = envVal !== undefined && envVal !== "" ? envVal : fileVal;
  return typeof value === "string" && value.trim().toLowerCase() === "native" ? "native" : "guide";
}

function pickPartialImages(envVal: string | undefined, fileVal: unknown): 0 | 1 | 2 | 3 {
  const value = envVal !== undefined && envVal !== "" ? envVal : fileVal;
  const count = typeof value === "number" || typeof value === "string" ? Math.trunc(Number(value)) : 0;
  return Number.isFinite(count) && count > 0 ? (Math.min(count, 3) as 1 | 2 | 3) : 0;
}

export function readImageLaneConfig(env: NodeJS.ProcessEnv, fileCfg: Record<string, unknown>): ImageLaneConfig {
  const file = (fileCfg.imageLane && typeof fileCfg.imageLane === "object" ? fileCfg.imageLane : {}) as Record<string, unknown>;
  return Object.freeze({
    grokB64: pickSwitch(env.IMGGEN2_IMAGE_LANE_GROK_B64, file.grokB64, false),
    outputCompression: pickSwitch(env.IMGGEN2_IMAGE_LANE_OUTPUT_COMPRESSION, file.outputCompression, false),
    maskField: pickMaskField(env.IMGGEN2_IMAGE_LANE_MASK_FIELD, file.maskField),
    partialImages: pickPartialImages(env.IMGGEN2_IMAGE_LANE_PARTIAL_IMAGES, file.partialImages),
    batchN: pickSwitch(env.IMGGEN2_IMAGE_LANE_BATCH_N, file.batchN, false),
  });
}
