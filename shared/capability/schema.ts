import { z } from "zod";
import { ModelControlSpecSchema } from "./controls.js";

/** Contract name of the model capability document served by `GET /api/capabilities/models`. */
export const MODEL_CAPABILITIES_SCHEMA_ID = "imggen2.model-capabilities/1" as const;

/** Who pays: the user's own subscription, HeiTuz credits, or a development-only path. */
export const BILLING_KINDS = ["subscription", "credits", "dev"] as const;

/**
 * Whether the pixel size a caller asks for is what comes back.
 *  exact       requested size is delivered as asked
 *  ratio-only  the request names only an aspect ratio; the pixel size is not guaranteed
 *              (this says what the request can fix, not what anybody measured)
 *  unverified  nobody has measured it; callers must not promise a size (Codex OAuth: one
 *              measurement, 1024 asked and 1254 returned for a 1:1 image, is not enough to
 *              say more)
 */
export const OUTPUT_SIZE_KINDS = ["exact", "ratio-only", "unverified"] as const;

/** How the lane declares its size option (`ImageOptionContract.size` in lib/providers/types.ts). */
export const SIZE_CONTRACTS = ["unverified-output", "ratio-mapped", "fixed", "workflow"] as const;

export const IMAGE_OPTION_NAMES = [
  "quality", "size", "format", "moderation", "reasoningEffort", "webSearchEnabled", "imageToolModel",
] as const;

export const ModelCapabilitySchema = z.object({
  /** Lane (route) the request goes through: `oauth`, `api`, `kie`, ... */
  lane: z.string().min(1),
  model: z.string().min(1),
  /**
   * What renders the pixels when that is not the model itself: the GPT-6 model on
   * the OAuth lane only plans and `gpt-image-2` renders. null means the model is
   * its own renderer, or the lane picks a default.
   */
  renderer: z.string().min(1).nullable(),
  kind: z.enum(["image", "video"]),
  billing: z.enum(BILLING_KINDS),
  /** A submission whose outcome is unknown can be looked up again instead of re-submitted. */
  supportsReconcile: z.boolean(),
  /** The provider can stop work that already started; otherwise only the local wait is aborted. */
  supportsCancel: z.boolean(),
  operations: z.object({
    generate: z.boolean(),
    edit: z.boolean(),
    mask: z.boolean(),
    streaming: z.boolean(),
  }),
  /** Maximum reference inputs per mode. 0 means the mode takes none. */
  referenceLimits: z.object({
    image: z.number().int().min(0),
    edit: z.number().int().min(0),
    video: z.number().int().min(0),
  }),
  outputSize: z.enum(OUTPUT_SIZE_KINDS),
  /** The measurement behind `outputSize`, when someone took one. */
  outputSizeEvidence: z.string().optional(),
  options: z.object({
    fields: z.array(z.enum(IMAGE_OPTION_NAMES)),
    sizeContract: z.enum(SIZE_CONTRACTS),
  }),
  /** The effective control spec for this (lane, model, renderer). */
  controls: ModelControlSpecSchema,
});

export const ModelCapabilityListSchema = z.object({
  schema: z.literal(MODEL_CAPABILITIES_SCHEMA_ID),
  capabilities: z.array(ModelCapabilitySchema),
  /** Lanes whose models exist only at run time (ComfyUI workflows); none are listed above. */
  runtimeLanes: z.array(z.string()),
});

export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;
export type ModelCapabilityList = z.infer<typeof ModelCapabilityListSchema>;
export type BillingKind = (typeof BILLING_KINDS)[number];
export type OutputSizeKind = (typeof OUTPUT_SIZE_KINDS)[number];
export type SizeContract = (typeof SIZE_CONTRACTS)[number];
export type ImageOptionName = (typeof IMAGE_OPTION_NAMES)[number];
export type ReferenceMode = keyof ModelCapability["referenceLimits"];
