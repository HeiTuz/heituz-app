import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build, stop } from "esbuild";

// #76: run the shipped components, hooks, store and price owner against memory-only
// HTTP answers. The toast kit's output adapter records labels; no browser is started.
const root = fileURLToPath(new URL("../", import.meta.url));
interface Scenario {
  readonly multimode: boolean;
  readonly duplicate: boolean;
  readonly balance: number;
  readonly basis: "firm" | "provisional";
}
interface SurfacePrices {
  readonly toast: string | null;
  readonly entry: string | null;
  readonly result: string | null;
}
interface Harness { prices(input: Scenario): Promise<SurfacePrices> }

const entry = `
  import { act, createElement } from "react";
  import { createRoot } from "react-dom/client";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { Toast } from "./ui/src/components/Toast";
  import { GenerateEntryReason } from "./ui/src/components/composer/GenerateEntrySlot";
  import { OtherModelCta } from "./ui/src/components/result/OtherModelCta";
  import { refreshCreditPlan } from "./ui/src/hooks/useCreditPlan";
  import { refreshLaneCatalog, subscribeLaneCatalog } from "./ui/src/lib/laneCatalog";
  import { recorded } from "credit-toast-output";
  const model = "shared-image";
  const capability = (lane, billing) => ({ lane, model, kind: "image", billing });
  const lane = (amount, basis) => ({ status: "ready", models: { image: [], video: [] },
    creditHints: { [model]: { amount, basis } } });
  const plan = (balance) => ({ state: "ready-beta", accountId: "fixture-account", creditAccess: true,
    paymentsOpen: false, view: { balance: { available: balance, granted: 100, held: 0 },
      enrollment: null, plans: [], addons: [] } });
  const item = { provider: "oauth", model: "account-image", filename: "fixture.png", mediaType: "image" };
  export async function prices(input) {
    const previous = useAppStore.getState();
    const originalFetch = globalThis.fetch;
    const catalog = { "credit-batch": lane(1.5, input.basis),
      ...(input.duplicate ? { fal: lane(99, "firm") } : {}) };
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push([String(url), options?.method ?? "GET"]);
      if (options?.method && options.method !== "GET") throw new Error("unexpected write: " + url);
      if (url === "/api/models") return Response.json({ ok: true, lanes: catalog });
      if (url === "/api/credit-plan") return Response.json(plan(input.balance));
      if (url === "/api/keys/status") return Response.json({});
      throw new Error("unexpected request: " + url);
    };
    useAppStore.setState({ locale: "en", uiMode: "classic", settingsOpen: false,
      provider: "oauth", imageModel: "account-image", multimode: input.multimode,
      count: 3, multimodeMaxImages: 6, videoModelSelected: false, inFlight: [],
      modelCapabilities: [capability("credit-batch", "credits"),
        ...(input.duplicate ? [capability("fal", "credits")] : [])],
      toastLog: [], errorCardLog: [] });
    const off = subscribeLaneCatalog(() => {});
    const container = document.createElement("div");
    document.body.append(container);
    const mounted = createRoot(container);
    try {
      await Promise.all([refreshCreditPlan(), refreshLaneCatalog()]);
      recorded.length = 0;
      await act(async () => { mounted.render(createElement("div", null,
        createElement(Toast), createElement(GenerateEntryReason, { entry: "connect" }),
        createElement(OtherModelCta, { item }))); });
      await act(async () => { useAppStore.getState().showErrorCard("ACCOUNT_LIMIT_REACHED"); });
      const answer = { toast: recorded.at(-1)?.secondaryCta?.label ?? null,
        entry: container.querySelector(".generate-row__credit-switch")?.textContent ?? null,
        result: container.querySelector(".result-actions__offer button")?.textContent ?? null };
      if (calls.some(([, method]) => method !== "GET")) throw new Error("an offer sent a run");
      return answer;
    } finally {
      await act(async () => { mounted.unmount(); });
      off(); container.remove();
      useAppStore.setState(previous, true);
      globalThis.fetch = originalFetch;
    }
  }
`;

async function load(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-credit-parity-"));
  const requireUi = createRequire(join(root, "ui/package.json"));
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: entry },
      bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
      nodePaths: [join(root, "ui/node_modules")],
      define: { "process.env.NODE_ENV": '"development"', "import.meta.env": "{}" },
      plugins: [{ name: "native-react", setup(b) {
        // Keep React's native module.require("timers") in act; bundling it selects
        // the browser MessageChannel fallback, whose Node ports outlive the test.
        b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, (args) => ({ path: requireUi.resolve(args.path), external: true }));
      } }, { name: "toast-output", setup(b) {
        b.onResolve({ filter: /^credit-toast-output$/ }, () => ({ path: "output", namespace: "toast-output" }));
        b.onResolve({ filter: /^(\.\/ui|\.\.\/ui)$/ }, (args) =>
          /components\/(Toast|result\/OtherModelCta)\.tsx$/.test(args.importer)
            ? { path: "output", namespace: "toast-output" } : undefined);
        b.onLoad({ filter: /.*/, namespace: "toast-output" }, () => ({ loader: "js", resolveDir: root, contents: `
          export { Button } from "./ui/src/components/ui/Button";
          export const recorded = [];
          const show = (options) => { recorded.push(options); return () => {}; };
          export const useToast = () => show;
        ` }));
      } }, { name: "css", setup(b) {
        b.onResolve({ filter: /\.css$/ }, () => ({ path: "css", namespace: "css" }));
        b.onLoad({ filter: /.*/, namespace: "css" }, () => ({ contents: "", loader: "js" }));
      } }],
    });
    const output = result.outputFiles[0];
    assert.ok(output, "the source component bundle exists");
    const file = join(dir, "parity.cjs");
    writeFileSync(file, output.text);
    return createRequire(import.meta.url)(file);
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("#76: all three offers show the covered lane price, including duplicate model IDs and multimode", async () => {
  const requireUi = createRequire(join(root, "ui/package.json"));
  const { parseHTML } = requireUi("linkedom");
  const { window } = parseHTML("<html><body></body></html>");
  const storage = new Map<string, string>();
  const globals = { window, document: window.document, navigator: { language: "en", languages: ["en"], userAgent: "node" },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } },
    IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  try {
    const view = await load();
    for (const multimode of [false, true]) for (const duplicate of [false, true]) {
      const expected = multimode ? 12 : 6; // ceil(1.5) per image, then count (3) or cap (6).
      for (const basis of ["firm", "provisional"] as const) {
        const labels = await view.prices({ multimode, duplicate, balance: expected, basis });
        const prices = Object.fromEntries(Object.entries(labels).map(([surface, label]) =>
          [surface, label?.match(/(?:about\s+)?(\d+)\s+credits/)?.[1] ?? null]));
        assert.deepEqual(prices, { toast: String(expected), entry: String(expected), result: String(expected) },
          JSON.stringify({ multimode, duplicate, basis, labels }));
        if (basis === "provisional") for (const label of Object.values(labels)) assert.match(label ?? "", /from about/);
        assert.deepEqual(await view.prices({ multimode, duplicate, balance: expected - 1, basis }),
          { toast: null, entry: null, result: null }, "no surface offers an unaffordable run");
      }
    }
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});
