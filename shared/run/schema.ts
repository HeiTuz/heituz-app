import { z } from "zod";
import { RUN_MODES, REUSE_POLICIES } from "./plan.js";
import { NodeInputSchema, RunSettingsSchema } from "./settings.js";

const IdSchema = z.string().min(1).max(256);

/**
 * What the app sends to start a run. It names WHAT to run (a saved graph at a version and one target node, or a built-in
 * template with bindings), HOW (mode, reuse, spend cap, the plan the user confirmed) and the app's own context
 * (`settings`, `nodeInputs`). It never carries a provider request: the engine builds the request of every step from
 * the graph, and the snapshot of what a result was made with comes from the same place.
 *
 *  graph     `sessionId`, `graphVersion`, `targets`, `mode`
 *  template  `template: { id, version?, bindings }` - the form. The engine instantiates the template into a workflow and
 *            plans it exactly as it plans a saved graph.
 */
export const TemplateRefSchema = z.object({
  id: z.string().min(1).max(64),
  version: z.number().int().min(1).optional(),
  /** The values of the template's exposed parameters, by key. */
  bindings: z.record(z.string().max(128), z.unknown()),
}).strict();
export type TemplateRef = z.infer<typeof TemplateRefSchema>;

export const RunSubmissionSchema = z.object({
  sessionId: IdSchema.optional(),
  graphVersion: z.number().int().min(0).optional(),
  /** One node, or (upstream mode only) up to 8 nodes planned together: their shared ancestors run once. The first is the primary. */
  targets: z.array(IdSchema).min(1).max(8).optional(),
  mode: z.enum(RUN_MODES).optional(),
  template: TemplateRefSchema.optional(),
  spendCap: z.number().finite().min(0).optional(),
  /**
   * The job id the client follows. Characters and length are the ones the request logger and the KIE resume accept
   * (a different id would be replaced by a random one there); 120 leaves room for the `.<n>` of a step's job id.
   */
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/),
  /** Runs are always asynchronous; the shared submit helper of the app adds this flag, so it is accepted and ignored. */
  async: z.boolean().optional(),
  /** Applies to the target. The default `never` runs it again; `if-same-input` takes an identical earlier result. */
  reuse: z.enum(REUSE_POLICIES).optional(),
  /** Applies to the steps before the target in every mode (the prompt steps of the target too). The default is `if-same-input`. */
  upstreamReuse: z.enum(REUSE_POLICIES).optional(),
  /**
   * How many images the target node makes in this run: at most the graph's `n`, and only with it. It is what "run the
   * failed cells again" sends - the same node, as many images as cells that did not succeed - and it lasts no longer
   * than this run: the graph's own `n` is untouched. A template run has no graph to read `n` from, so it takes none.
   */
  count: z.number().int().min(1).optional(),
  /**
   * Which of the target's images `count` makes again, by their 0-based place in the node's batch (the failed cells). Only with
   * `count`, one place per image. A writer that varies its batch (U3c) then tells each image the place it had, not 1..count.
   */
  slots: z.array(z.number().int().min(0)).optional(),
  /** Build and return the plan (steps, reuse, estimates) without committing anything. */
  dryRun: z.boolean().optional(),
  /** The plan hash the user was shown; a different plan now is refused (409 PLAN_CHANGED). */
  expectedPlanHash: z.string().min(1).max(128).optional(),
  /**
   * The user's explicit decision to generate again although the node's earlier attempt is in doubt
   * (unknown, or accepted and only waiting to be looked up) and may have been billed. Names that
   * attempt; the new attempt points at it and the old one stays in the ledger.
   */
  supersedesAttemptId: IdSchema.optional(),
  settings: RunSettingsSchema.optional(),
  nodeInputs: z.record(IdSchema, NodeInputSchema).optional(),
}).strict().superRefine((value, ctx) => {
  const graph = value.sessionId !== undefined || value.graphVersion !== undefined || value.targets !== undefined || value.mode !== undefined;
  if (value.template) {
    if (graph) ctx.addIssue({ code: "custom", path: ["template"], message: "a template run takes no sessionId, graphVersion, targets or mode" });
    if (value.count !== undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "a template run takes no count" });
  } else if (value.sessionId === undefined || value.graphVersion === undefined || value.targets === undefined || value.mode === undefined) {
    ctx.addIssue({ code: "custom", path: ["sessionId"], message: "a run names sessionId, graphVersion, targets and mode, or a template" });
  } else {
    if (value.targets.length > 1 && value.mode !== "upstream") ctx.addIssue({ code: "custom", path: ["targets"], message: "several targets run only in upstream mode" });
    if (new Set(value.targets).size !== value.targets.length) ctx.addIssue({ code: "custom", path: ["targets"], message: "targets are listed once each" });
    if (value.targets.length > 1 && value.count !== undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "count applies to a single target" });
  }
  if (value.slots !== undefined && (value.count === undefined || value.slots.length !== value.count || new Set(value.slots).size !== value.slots.length)) {
    ctx.addIssue({ code: "custom", path: ["slots"], message: "slots name each image of count once" });
  }
});

export type RunSubmission = z.infer<typeof RunSubmissionSchema>;

/** A submission whose graph fields are present (the refinement above guarantees all or none). */
export type GraphRunSubmission = RunSubmission & { sessionId: string; graphVersion: number; targets: string[]; mode: "node" | "upstream" | "dirty" };

export function isGraphSubmission(value: RunSubmission): value is GraphRunSubmission {
  return value.template === undefined;
}
