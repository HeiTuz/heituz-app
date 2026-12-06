import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import type { RunPlanView } from "../ui/src/lib/api-runs.ts";
import type { PlanDialogModel, PlanDialogOutcome } from "../ui/src/lib/runPlanDialogModel.ts";

/**
 * The form's real confirmation flow (`startConfirmedPlan`, ui/src/store/storeFormPlan.ts) bundled for node, with a recording `fetch`
 * and a credit context the test sets. The credit-invariant tests run it to see what a run sends and when, instead of reading its source.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

export interface RecordedPost { readonly dryRun: boolean; readonly body: Record<string, unknown> }
export type Ask = (model: PlanDialogModel) => Promise<PlanDialogOutcome | null>;
export interface Answer { readonly status: number; readonly body: unknown }

export interface Flow {
  /** The posts to /api/runs, in order. */
  readonly posts: RecordedPost[];
  /** Runs the flow once. `answers` serve the next POSTs in order: a dry run is answered with `plans`, a send with `sends` (default: 200 + the plan). */
  run(plans: readonly RunPlanView[], ask: Ask, options?: { sends?: readonly Answer[]; skipDialog?: (plan: RunPlanView) => boolean }): Promise<boolean>;
  setCreditContext(context: object): void;
  forgetDontAsk(): void;
}

interface Bundle {
  startConfirmedPlan(submission: unknown, bindings: unknown, ask: Ask, skip?: (plan: RunPlanView) => boolean): Promise<boolean>;
  forgetDontAskForTests(): void;
}

async function bundle(): Promise<Bundle> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "ts", contents: [
        'export { startConfirmedPlan } from "./ui/src/store/storeFormPlan.ts";',
        'export { forgetDontAskForTests } from "./ui/src/lib/planDontAsk.ts";',
      ].join("\n") },
      bundle: true, write: false, format: "iife", globalName: "creditInvariantFlow", platform: "browser", logLevel: "silent",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "import.meta.env": "{}" },
      plugins: [{ name: "credit-context", setup(b) {
        b.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "credit-context", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: [
          "export const readCreditContext = async () => globalThis.__creditContext ?? {};",
          'export const readCreditRunState = async () => "ready";',
          "export const useCreditPlan = () => null;",
          "export const refreshCreditPlan = async () => {};",
          "export const cloudLogin = async () => {};",
          "export const cloudLogout = async () => \"signedOut\";",
        ].join("\n") }));
      } }],
    });
    const output = result.outputFiles[0];
    if (!output) throw new Error("the form flow bundle is empty");
    return new Function(output.text + "\nreturn creditInvariantFlow;\n//# sourceURL=credit-invariant-flow.js")() as Bundle;
  } finally { await stop(); }
}

const BINDINGS = { prompt: "a quiet harbour", provider: "oauth" };
const SUBMISSION = { template: { id: "basic-image", version: 1, bindings: BINDINGS }, requestId: "req-credit-invariant" };

/** Builds the flow over a recording fetch; `restore` puts the real one back. */
export async function createFlow(): Promise<{ flow: Flow; restore: () => void }> {
  // The app's stores read localStorage while they load (the browser id, saved settings): a memory one stands in for the page's.
  const rows = new Map<string, string>();
  const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); },
  } });
  const flow = await bundle();
  const realFetch = globalThis.fetch;
  const posts: RecordedPost[] = [];
  let plans: readonly RunPlanView[] = [];
  let sends: readonly Answer[] = [];
  let planAt = 0;
  let sendAt = 0;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/api/runs")) return new Response("{}", { status: 404 });
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const dryRun = body.dryRun === true;
    posts.push({ dryRun, body });
    if (dryRun) return Response.json(plans[Math.min(planAt++, plans.length - 1)]);
    const answer = sends[sendAt++] ?? { status: 200, body: plans[Math.min(planAt, plans.length) - 1] };
    return Response.json(answer.body, { status: answer.status });
  }) as typeof fetch;
  const api: Flow = {
    posts,
    async run(next, ask, options = {}) {
      posts.length = 0; plans = next; sends = options.sends ?? []; planAt = 0; sendAt = 0;
      return flow.startConfirmedPlan(SUBMISSION, BINDINGS, ask, options.skipDialog);
    },
    setCreditContext(context) { (globalThis as { __creditContext?: object }).__creditContext = context; },
    forgetDontAsk() { flow.forgetDontAskForTests(); },
  };
  return { flow: api, restore: () => { globalThis.fetch = realFetch;
    if (hadStorage) Object.defineProperty(globalThis, "localStorage", hadStorage); else Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "__creditContext"); } };
}
