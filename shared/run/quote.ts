import { z } from "zod";
import type { BillingKind } from "../capability/schema.js";
import { TemplateRefSchema, RunSubmissionSchema } from "./schema.js";
import { NodeInputSchema, RunSettingsSchema } from "./settings.js";

/**
 * POST /api/runs/quote: what a form run would cost, asked before the person decides (decisions-extra E10). It plans the run the way
 * `dryRun` does and answers with the price only. It never writes the ledger or the library, never holds a node, never calls a provider
 * or an account, and an answer is not a plan: nothing confirmed against it can be sent back to POST /api/runs.
 *
 * Only a form (template) run can be quoted; a saved graph has a plan route of its own. The fields that make a run a real run
 * (`dryRun`, `expectedPlanHash`, `spendCap`, `supersedesAttemptId`, `async`, `reuse`, `upstreamReuse`) are accepted so a client may reuse the
 * body it would send for the run, and are dropped. `sessionId`, `graphVersion`, `targets` and `mode` are refused (400): they name a saved node.
 * References count by number: a client may send a 1x1 image per reference instead of the photo.
 */
const ignored = z.unknown().optional();

export const RunQuoteRequestSchema = z.object({
  template: TemplateRefSchema,
  /** The id the plan is built under. Absent: the server makes a `quote-` one. It is never stored, so it never conflicts with a run's. */
  requestId: RunSubmissionSchema.shape.requestId.optional(),
  settings: RunSettingsSchema.optional(),
  nodeInputs: z.record(z.string().min(1).max(256), NodeInputSchema).optional(),
  dryRun: ignored, expectedPlanHash: ignored, spendCap: ignored, supersedesAttemptId: ignored, async: ignored, reuse: ignored, upstreamReuse: ignored,
}).strict();

export type RunQuoteRequest = z.infer<typeof RunQuoteRequestSchema>;

/**
 * The price of a run, cut down to what a cost line needs. `credits` is the sum over the steps that would be sent and are priced in
 * credits, null when there is none, and also null when `unavailable` (a partial sum would read as a total). `basis`: `exact` is a price;
 * `upper-bound` is the most it can cost; `provisional` is a start (a token-priced model can cost more). `unavailable` says a step that
 * would be sent has no price, or that the server refused to price the run.
 */
export interface RunQuote {
  readonly credits: number | null;
  readonly basis: "exact" | "upper-bound" | "provisional";
  readonly billing: BillingKind;
  readonly unavailable: boolean;
}
