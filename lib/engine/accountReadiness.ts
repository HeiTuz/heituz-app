import type { RunAccountReadiness } from "../../shared/run/accounts.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { grokLiveStatus } from "../grokStatus.js";
import { chatgptAccountState } from "../chatgptAccountState.js";
import type { PlannedRun } from "./planning/types.js";

const READY_TTL_MS = 10_000;
const grokChecks = new WeakMap<RuntimeContext, { at: number; result: Promise<RunAccountReadiness> }>();

async function readGrokAccount(ctx: RuntimeContext): Promise<RunAccountReadiness> {
  try {
    const live = await grokLiveStatus(ctx);
    // Match grokAccountReady's refused-refresh rule; a failed probe is not a refused login.
    if (live.status === "offline" && live.reason === "login_required") {
      return { account: "grok", ready: false, reason: "login_required" };
    }
    return live.status === "ready" ? { account: "grok", ready: true }
      : { account: "grok", ready: true, reason: "unknown" };
  } catch {
    return { account: "grok", ready: true, reason: "unknown" };
  }
}

function grokAccount(ctx: RuntimeContext): Promise<RunAccountReadiness> {
  const cached = grokChecks.get(ctx);
  if (cached && Date.now() - cached.at < READY_TTL_MS) return cached.result;
  const result = readGrokAccount(ctx);
  grokChecks.set(ctx, { at: Date.now(), result });
  return result;
}

function chatgptAccount(ctx: RuntimeContext): RunAccountReadiness {
  switch (chatgptAccountState(ctx)) {
    case "ready": return { account: "chatgpt", ready: true };
    case "login_required": return { account: "chatgpt", ready: false, reason: "login_required" };
    case "unknown": return { account: "chatgpt", ready: true, reason: "unknown" };
  }
}

export async function runAccountReadiness(ctx: RuntimeContext, planned: PlannedRun): Promise<readonly RunAccountReadiness[]> {
  const accounts = new Set<RunAccountReadiness["account"]>();
  for (const step of planned.steps) {
    const { lane } = step.planStep;
    if (step.attemptId === null || lane.billing !== "subscription") continue;
    if (lane.provider === "oauth" || lane.provider === "mpw:codex") accounts.add("chatgpt");
    if (lane.provider === "grok" || lane.provider === "mpw:grok") accounts.add("grok");
  }
  return Promise.all([...accounts].map((account) => account === "chatgpt" ? chatgptAccount(ctx) : grokAccount(ctx)));
}
