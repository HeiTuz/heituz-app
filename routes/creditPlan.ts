import type { Express, Request, Response } from "express";
import { planLinkRequestSchema, type CreditPlanAnswer } from "../shared/cloud/plans.js";
import { CloudClientError } from "../lib/cloud/client.js";
import { planPageUrl, type CreditPlanSource } from "../lib/cloud/creditPlan.js";
import type { RouteRuntimeContext } from "../lib/runtimeContext.js";

/**
 * The credit plan as the settings and the plan dialog read it:
 *   GET  /api/credit-plan        the state the screens branch on: unavailable | signedOut | error | ready (+ the plan view)
 *   POST /api/credit-plan/link   the address a payment page opens at: { intent, planId?, addonId? } -> { url }
 * Without a source (no HeiTuz sign-in yet) the answer is "unavailable" and the screens show "coming soon". The app never takes
 * a payment: the address goes to the system browser, and the web payment page does the rest with the user's own session.
 */
function answerOf(error: unknown): CreditPlanAnswer {
  if (error instanceof CloudClientError) return error.status === 401 ? { state: "signedOut" } : { state: "error", code: error.code };
  return { state: "error", code: "CREDIT_PLAN_READ_FAILED" };
}

async function readAnswer(source: CreditPlanSource | undefined): Promise<CreditPlanAnswer> {
  if (!source) return { state: "unavailable" };
  try {
    const view = await source.read();
    if ("state" in view) return view;
    return { state: "ready", view, ...(view.balance.creditAccess === undefined ? {} : { creditAccess: view.balance.creditAccess }),
      ...(view.balance.consentCurrent === undefined ? {} : { consentCurrent: view.balance.consentCurrent }), ...(source.paymentsOpen === undefined ? {} : {
      paymentsOpen: source.paymentsOpen, hasGrants: view.balance.granted > 0,
    }) };
  } catch (error) { return answerOf(error); }
}

/** Only an https address leaves the app for the system browser. */
const isWebPage = (value: string): boolean => { try { return new URL(value).protocol === "https:"; } catch { return false; } };

async function link(source: CreditPlanSource | undefined, req: Request, res: Response): Promise<void> {
  const parsed = planLinkRequestSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: { code: "INVALID_BODY", message: "intent, planId and addonId are the only fields" } }); return; }
  if (!source) { res.status(503).json({ error: { code: "CREDIT_PLAN_UNAVAILABLE", message: "The credit plan is not available yet" } }); return; }
  if (source.paymentsOpen === false) {
    res.status(409).json({ error: { code: "CREDIT_PAYMENTS_CLOSED", message: "Beta credits are granted by the operator" } }); return;
  }
  const { intent, planId, addonId } = parsed.data;
  try {
    if (intent === "subscribe" && !planId) { res.status(400).json({ error: { code: "INVALID_BODY", message: "subscribe needs a planId" } }); return; }
    let url: string;
    if (intent === "subscribe" && planId) url = await source.checkoutUrl(planId);
    else {
      const view = await source.read();
      if ("state" in view) {
        res.status(409).json({ error: { code: "CREDIT_PAYMENTS_CLOSED", message: "Beta payments are closed" } }); return;
      }
      if (intent === "subscribe") return;
      url = planPageUrl(view, intent, { planId, addonId });
    }
    if (!isWebPage(url)) { res.status(502).json({ error: { code: "CREDIT_PLAN_LINK_REFUSED", message: "The payment page address is not an https address" } }); return; }
    res.json({ url });
  } catch (error) {
    const answer = answerOf(error);
    res.status(answer.state === "signedOut" ? 401 : 502).json({ error: { code: answer.state === "error" ? answer.code : "CREDIT_PLAN_SIGNED_OUT", message: "The payment page could not be prepared" } });
  }
}

export function registerCreditPlanRoutes(app: Express, ctx: Pick<RouteRuntimeContext, "creditPlanSource" | "cloudSession">): void {
  app.get("/api/credit-plan", async (_req, res) => {
    const answer = await readAnswer(ctx.creditPlanSource), session = ctx.cloudSession?.state();
    res.json(session?.state === "ready" && (answer.state === "ready" || answer.state === "ready-beta")
      ? { ...answer, accountId: session.accountId } : answer);
  });
  app.post("/api/credit-plan/link", (req, res) => link(ctx.creditPlanSource, req, res));
}
