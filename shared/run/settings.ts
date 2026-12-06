import { z } from "zod";

/**
 * What the app tells the engine about a run besides the graph. None of it is a provider request: the engine builds the
 * request of every step itself from the saved graph (text, MPW, parents, elements, per-node options) and from these.
 *
 *  - `settings`: the values of the panel the user was looking at when they pressed the button. They stand in for a node
 *    that does not carry its own (the same fallback the node canvas has always applied: the node's own provider, model and
 *    size win, then the node's draft options, then the panel).
 *  - `nodeInputs`: the images the app holds for a node that are not in the saved graph (reference images attached to the
 *    node). A reference is bytes (base64, with or without a `data:` prefix) or a stored result named by its sha256.
 */

/** A reference image: base64 bytes, or a result the ledger holds, named by the sha256 of its file. */
export const ReferenceInputSchema = z.union([
  z.string().min(1).max(64_000_000),
  z.object({ result: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
]);
export type ReferenceInput = z.infer<typeof ReferenceInputSchema>;

export const MPW_ENGINES = ["codex", "claude", "grok"] as const;
export type MpwEngineName = (typeof MPW_ENGINES)[number];

export const MpwPreferencesSchema = z.object({
  engine: z.enum(MPW_ENGINES).optional(),
  models: z.object({ codex: z.string().max(120), claude: z.string().max(120), grok: z.string().max(120) }).partial().optional(),
}).strict();

export const RunSettingsSchema = z.object({
  provider: z.string().min(1).max(64).optional(),
  model: z.string().max(160).optional(),
  size: z.string().max(64).optional(),
  quality: z.string().max(32).optional(),
  format: z.string().max(16).optional(),
  moderation: z.string().max(16).optional(),
  imageToolModel: z.string().max(64).nullable().optional(),
  reasoningEffort: z.string().max(16).optional(),
  webSearchEnabled: z.boolean().optional(),
  storyboard: z.boolean().optional(),
  /** NovelAI overrides and the negative prompt, exactly as the panel holds them (only read when the lane is NovelAI). */
  nai: z.record(z.string(), z.unknown()).optional(),
  mpw: MpwPreferencesSchema.optional(),
}).strict();
export type RunSettings = z.infer<typeof RunSettingsSchema>;

export const NodeInputSchema = z.object({
  references: z.array(ReferenceInputSchema).max(32).optional(),
  /** Run this node at another size than its own (the "other size" action). */
  size: z.string().max(64).optional(),
  /** Read this result as the node's parent instead of the saved graph's (null: no parent). */
  parentNodeId: z.string().min(1).max(256).nullable().optional(),
}).strict();
export type NodeInput = z.infer<typeof NodeInputSchema>;
