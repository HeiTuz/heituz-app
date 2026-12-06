import { z } from "zod";
import { MASK_MODES } from "./controlTypes.js";

/**
 * The zod schema of a model's control spec, for the capability document. The spec types and the functions over them live in
 * `controlTypes.ts`, which has no zod and is what the renderer imports; this file adds the schema and re-exports the rest.
 */
export * from "./controlTypes.js";

const values = z.array(z.string().min(1)).min(1);
const limit = z.number().int().min(0);

export const ModelControlSpecSchema = z.object({
  /** Aspect ratios a user picks from. null: no ratio pick (see `ModelControlSpec`). */
  ratios: values.nullable(),
  /** Resolution tiers next to the ratio. null: no tier pick. */
  tiers: values.nullable(),
  /** Quality values the request keeps. null: the model takes no quality option. */
  qualities: values.nullable(),
  /** Whether a request may carry a seed. */
  seed: z.boolean(),
  /** Output formats the request keeps. null: the model takes no format option. */
  formats: values.nullable(),
  mask: z.enum(MASK_MODES),
  /** Reference inputs per mode, the app's own cap already applied. Same numbers as the capability's `referenceLimits`. */
  referenceLimits: z.object({ image: limit, edit: limit, video: limit }),
  /** Longest prompt the request path accepts, in characters. null: no limit of its own. */
  promptMaxChars: z.number().int().positive().nullable(),
  /** Model-specific options shown folded away (`moderation`, `reasoningEffort`, ...), in display order. */
  advanced: z.array(z.string().min(1)),
});

// The interface in controlTypes.ts and this schema must describe the same object. shared/capability/build.ts assigns a resolved
// interface value to `ModelCapability["controls"]` (the schema's type), so strict `npm run typecheck` fails when they drift.
