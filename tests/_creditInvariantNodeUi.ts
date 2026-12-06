import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import type { RunPlanView } from "../ui/src/lib/api-runs.ts";
import type { Ask, RecordedPost } from "./_creditInvariantUi.ts";

/**
 * The node run's real confirmation flow (`runNodePlanImpl`, ui/src/store/storeNodeRunPlan.ts) bundled for node, over a small stand-in of
 * the store (one image node on an open session) and a recording `fetch`. It is the node-side twin of _creditInvariantUi.ts: the credit
 * invariant tests run it to see what a node run sends and when, so a rewrite of the node screen cannot send a credit run unasked.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

export interface NodeFlow {
  /** The posts to /api/runs (plan then send), in order. */
  readonly posts: RecordedPost[];
  run(plan: RunPlanView, ask: Ask, options?: { forceConfirm?: boolean }): Promise<boolean>;
  setCreditContext(context: object): void;
  forgetDontAsk(): void;
}

interface Bundle {
  runNodePlanImpl(clientId: string, mode: string, set: (patch: object) => void, get: () => object, ask: Ask, options?: object): Promise<boolean>;
  forgetDontAskForTests(): void;
}

async function bundle(): Promise<Bundle> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "ts", contents: [
        'export { runNodePlanImpl } from "./ui/src/store/storeNodeRunPlan.ts";',
        'export { forgetDontAskForTests } from "./ui/src/lib/planDontAsk.ts";',
      ].join("\n") },
      bundle: true, write: false, format: "iife", globalName: "creditInvariantNodeFlow", platform: "browser", logLevel: "silent",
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
    if (!output) throw new Error("the node flow bundle is empty");
    return new Function(output.text + "\nreturn creditInvariantNodeFlow;\n//# sourceURL=credit-invariant-node-flow.js")() as Bundle;
  } finally { await stop(); }
}

const SESSION = "session-credit-invariant";
const NODE_ID = "n1";

/** The parts of the store a node run reads: one image node, an open session with a saved graph, and the panel values of a fal image run. */
function stateOf(): Record<string, unknown> {
  const node = { id: NODE_ID, type: "imageNode", position: { x: 0, y: 0 }, data: { prompt: "a quiet harbour", status: "idle", n: 1 } };
  return {
    nodeRunPlan: null, nodeBatchRunning: false, graphNodes: [node], graphEdges: [], activeSessionId: SESSION, activeSessionGraphVersion: 3,
    provider: "fal", imageModel: "nano-banana-2", quality: "low", format: "png", moderation: "auto", imageToolModel: null,
    reasoningEffort: "medium", reasoningEffortChosen: false, webSearchEnabled: false, storyboardActive: false, naiOptionOverrides: {}, negativePrompt: "",
    getResolvedSize: () => "1024x1024",
    showToast: () => {}, scheduleGraphSave: () => {}, flushGraphSave: async () => {},
  };
}

/** Builds the node flow over a recording fetch; `restore` puts the real one back. */
export async function createNodeFlow(): Promise<{ flow: NodeFlow; restore: () => void }> {
  const rows = new Map<string, string>();
  const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); },
  } });
  const flow = await bundle();
  const realFetch = globalThis.fetch;
  const posts: RecordedPost[] = [];
  let plan: RunPlanView | null = null;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/api/runs")) return new Response("{}", { status: 404 });
    if (init?.method !== "POST") {
      // The run is followed in the ledger: it answers at once with a run that has ended, so nothing here waits.
      return Response.json({ runs: [{ requestId: new URL(url, "http://x").searchParams.get("requestId"), sessionId: SESSION, state: "succeeded", mode: "upstream", steps: [] }] });
    }
    const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
    posts.push({ dryRun: body.dryRun === true, body });
    return Response.json(plan);
  }) as typeof fetch;
  const api: NodeFlow = {
    posts,
    async run(next, ask, options = {}) {
      posts.length = 0; plan = next;
      const state = stateOf();
      const set = (patch: object): void => { Object.assign(state, patch); };
      return flow.runNodePlanImpl(NODE_ID, "upstream", set, () => state, ask, options);
    },
    setCreditContext(context) { (globalThis as { __creditContext?: object }).__creditContext = context; },
    forgetDontAsk() { flow.forgetDontAskForTests(); },
  };
  return { flow: api, restore: () => { globalThis.fetch = realFetch;
    if (hadStorage) Object.defineProperty(globalThis, "localStorage", hadStorage); else Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "__creditContext"); } };
}
