import type { Page } from "@playwright/test";
import { serveCreditPlan, type CreditBalanceInput, type CreditPlanServer, type CreditState } from "./creditStates";
import { serveImageAccounts, type ImageAccountCombo, type ImageAccounts } from "./imageAccounts";
import { serveRunPlans, type PlanKind, type PlanOptions, type RunPlanServer } from "./runPlans";

/**
 * The situations the confirmation dialog and the cost line have to read, each one a credit answer plus a plan body (and, for the ceiling, the
 * per-run limit the app would apply). `shortfall` is a firm plan that costs more than the balance; `overRunCap` is a firm plan that costs more
 * than a tenth of the monthly grant (the default ceiling), with enough balance; `beta` is a firm plan on a beta account, where nothing can be bought.
 */
export interface FlowScenario {
  readonly credit: CreditState;
  readonly balance: CreditBalanceInput;
  readonly plan: PlanKind;
  readonly options: PlanOptions;
}

export const FLOW_SCENARIOS = {
  firm: { credit: "ready", balance: { available: 70, granted: 100, plan: true }, plan: "firm", options: { credits: 6 } },
  provisional: { credit: "ready", balance: { available: 70, granted: 100, plan: true }, plan: "provisional", options: { credits: 6 } },
  mixed: { credit: "ready", balance: { available: 70, granted: 100, plan: true }, plan: "mixed", options: { credits: 6 } },
  shortfall: { credit: "ready", balance: { available: 3, granted: 100, plan: true }, plan: "firm", options: { credits: 6 } },
  overRunCap: { credit: "ready", balance: { available: 70, granted: 100, plan: true }, plan: "firm", options: { credits: 30 } },
  beta: { credit: "readyBeta", balance: { available: 70, granted: 100 }, plan: "firm", options: { credits: 6 } },
} as const satisfies Record<string, FlowScenario>;
export type FlowScenarioName = keyof typeof FLOW_SCENARIOS;

export interface ServedScenario {
  readonly credit: CreditPlanServer;
  readonly plans: RunPlanServer;
}

/** Serve a scenario: the credit answer, the dry-run plan and (optionally) the image accounts. Call before the first goto. */
export async function serveScenario(page: Page, name: FlowScenarioName, accounts?: ImageAccountCombo | ImageAccounts): Promise<ServedScenario> {
  const scenario: FlowScenario = FLOW_SCENARIOS[name];
  if (accounts !== undefined) await serveImageAccounts(page, accounts);
  const credit = await serveCreditPlan(page, scenario.credit, scenario.balance);
  const plans = await serveRunPlans(page, scenario.plan, scenario.options);
  return { credit, plans };
}
