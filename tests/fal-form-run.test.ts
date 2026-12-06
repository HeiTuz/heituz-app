import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { loadJobTrackingUiRuntime, type JobTrackingUiRuntime } from "./_jobTrackingUiFixture.ts";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { translate } from "../ui/src/i18n/translate.ts";

/**
 * The create form on the fal lane, from the form to the result (P5b S11c): the form's values go to the real run routes as the
 * bindings of `basic-image`, the plan is asked for (nothing is stored or sent), the plan dialog's model says what the screen would
 * ask, the answer a user would give goes back, the run is followed in the ledger and its result lands in the history. The app's
 * own store and plan model run for real, the server and the engine run for real, and fal is a queue on 127.0.0.1 that this test
 * owns; scripts/isolated.sh refuses every other connection. No key, no account, no real generation.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-fal-form-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

// What the server's own calls (the fal queue, the file host) use: the real fetch, taken before the app's `fetch` is replaced below.
const realFetch = globalThis.fetch;

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { MpwService } = await import("../lib/mpw/service.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");

class MapStorage implements Storage {
  readonly values = new Map<string, string>([["imggen2.browserId", "fal-form-run"]]);
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
}

interface Posted { readonly dryRun: boolean; readonly body: Record<string, any>; }

let fake: FakeFalQueue;
let app: Server;
let base = "";
let runtime: JobTrackingUiRuntime;
let enhanceCalls = 0;
const posted: Posted[] = [];
const history: any[] = [];
const toasts: Array<{ message: string; error: boolean }> = [];
const restore: Array<() => void> = [];

function installBrowserGlobals(): void {
  const storage = new MapStorage();
  const globals: Record<string, unknown> = {
    localStorage: storage, sessionStorage: new MapStorage(),
    window: Object.assign(new EventTarget(), { location: new URL("http://app.invalid/") }),
    // The app's relative URLs go to the server this test started; an absolute URL is the server's own business (fal's queue, on loopback).
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === "string" || input instanceof URL ? input : input.url;
      const url = new URL(String(target), base);
      if (url.pathname === "/api/credit-plan") return Promise.resolve(Response.json({ state: "unavailable" }));
      if (url.pathname === "/api/runs" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        posted.push({ dryRun: body.dryRun === true, body });
      }
      return realFetch(url, init);
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
}

before(async () => {
  fake = await FakeFalQueue.start(await tinyPng());
  const mpwService = new MpwService({
    codex: { async enhance({ input }) { enhanceCalls++; return { finalPrompt: `ENHANCED: ${input}` }; } },
  });
  const ctx = createTestRuntimeContext({ rootDir: DIR, oauthReadyState: "ready", falPort: fake.port(), falPollDelayMs: 0, mpwService,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "4mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  installBrowserGlobals();
  runtime = await loadJobTrackingUiRuntime();
});

after(async () => {
  for (const undo of restore.reverse()) undo();
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  await fake.close();
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The form as a user leaves it: the real store, its real size and route, the fal lane selected. */
function fillForm(over: Record<string, unknown> = {}): void {
  runtime.useFormRunStore.setState({ active: {}, templateHolds: [], checking: [], lastPlanHash: null, run: null });
  runtime.useMpwStore.setState({ enabled: false });
  posted.length = 0;
  history.length = 0;
  toasts.length = 0;
  runtime.useAppStore.setState({
    locale: "en", modelCapabilities: buildServerModelCapabilities(12).capabilities, uiMode: "classic", insertedPrompts: [],
    provider: "fal", imageModel: "seedream-5-5", imageToolModel: null, sizePreset: "fal:1:1:1.5K", quality: "low", format: "png", moderation: "low",
    reasoningEffort: "low", webSearchEnabled: false, promptMode: "direct", count: 1, multimode: false, storyboardActive: false, providerUrlReference: null,
    referenceImages: [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    // The library already holds earlier results, so a finished run is the plain line this test reads (a first result ever says more, tests/completion-toast.test.ts).
    history: [{ filename: "earlier-a.png" }, { filename: "earlier-b.png" }] as never,
    startInFlightPolling() {}, hydrateHistory() {},
    async addGeneratedHistoryItem(item: unknown) { history.push(item); },
    showToast(message: string, error?: boolean) { toasts.push({ message, error: Boolean(error) }); },
    showErrorCard(code: string) { toasts.push({ message: `card:${code}`, error: true }); },
    prompt: "a harbour at dusk", ...over,
  });
}

/** What a user does in the plan dialog: the answer `planOutcome` allows. `adjust` can force a value the screen would not let through. */
function user(asked: any[], adjust?: (model: any) => { spendCap: number | null }) {
  return async (model: any) => {
    asked.push(model);
    if (adjust) return { ...adjust(model), dontAsk: false };
    return runtime.planOutcome(model, false, true);
  };
}
const run = (ask: ReturnType<typeof user>) => runtime.runCreateImpl(undefined, runtime.useAppStore.setState, runtime.useAppStore.getState, ask);
const submits = () => posted.filter((entry) => !entry.dryRun);
const dryRuns = () => posted.filter((entry) => entry.dryRun);

// fal is retired: the form offers Seedream 5.5 only, and its price is a firm quote. The provisional-price, no-price and MPW-plus-credits
// scenarios of the other fal models cannot be reached from the form any more (their models resolve to Seedream 5.5), so they are not run here.
test("Seedream 5.5, 1.5K, one image: the plan is a firm quote, the dialog asks for a ceiling that starts at it, the run goes out under it, and the result lands in the history", async () => {
  fillForm({ prompt: "a harbour at dusk, seedream" });
  const asked: any[] = [];
  const before = fake.posts.length;
  await run(user(asked));
  // The plan came first, from the form's values as the template's bindings, and it reached nothing.
  assert.equal(dryRuns().length, 1);
  assert.deepEqual(dryRuns()[0]!.body.template.bindings, { prompt: "a harbour at dusk, seedream", mpwEnabled: false, provider: "fal", model: "seedream-5-5", size: "fal:1:1:1.5K", format: "png", promptMode: "direct" });
  assert.equal(asked.length, 1);
  const [model] = asked;
  assert.equal(model.rows.length, 1);
  assert.equal(model.rows[0].lane.provider, "fal");
  assert.equal(model.rows[0].lane.billing, "credits");
  assert.equal(model.rows[0].estimate.kind, "credits");
  assert.equal(model.rows[0].estimate.provisional, undefined);
  assert.ok(model.totals.credits > 0 && Number.isInteger(model.totals.credits));
  assert.equal(model.totals.creditsDevQuote, true, "the price is marked as the development table's");
  assert.equal(model.provisional, false);
  assert.equal(model.needsSpendCap, true);
  assert.equal(model.spendCapMin, model.totals.credits);
  assert.equal(model.spendsCredits, true, "the one policy line goes with it");
  assert.equal(model.blocked, null);
  assert.equal(submits().length, 1);
  assert.equal(submits()[0]!.body.expectedPlanHash, model.planHash);
  assert.equal(submits()[0]!.body.spendCap, model.spendCapMin, "the default ceiling is the quote");
  assert.equal(fake.posts.length, before + 1, "one fal submission");
  assert.equal(fake.posts.at(-1)!.endpoint, "bytedance/seedream/v5.5/text-to-image");
  assert.equal(fake.posts.at(-1)!.body.num_images, 1);
  // The result is in the history, from the ledger's own record of the run.
  assert.equal(history.length, 1);
  assert.equal(history[0].provider, "fal");
  assert.equal(history[0].model, "seedream-5-5");
  assert.equal(history[0].size, "fal:1:1:1.5K");
  assert.match(history[0].filename, /\.(png|jpg|jpeg|webp)$/);
  assert.match(toasts.at(-1)!.message, /^Generated in [\d.]+s\.$/);
  assert.equal(toasts.at(-1)!.error, false);
  assert.deepEqual(runtime.useFormRunStore.getState().active, {});
  assert.equal(runtime.useAppStore.getState().activeGenerations, 0);
});

test("the dialog and the server agree: a ceiling one credit under the firm quote is refused before anything is sent", async () => {
  fillForm({ prompt: "a harbour at dusk, firm cap" });
  const before = fake.posts.length;
  const askedFirm: any[] = [];
  await run(user(askedFirm, (model) => ({ spendCap: model.spendCapMin - 1 })));
  assert.equal(submits()[0]!.body.spendCap, askedFirm[0].spendCapMin - 1);
  assert.equal(fake.posts.length, before, "the ceiling under the quote was refused");
  assert.deepEqual(toasts, [{ message: translate("en", "toast.spendCapExceeded"), error: true }]);
  assert.equal(history.length, 0);
});

test("a form that carries something the template does not is stopped before any request, and so is a credit model of a product build", async () => {
  // The classic request refuses fal, so a form on the fal lane with the storyboard on has nowhere to go: nothing is asked or sent.
  fillForm({ prompt: "a harbour at dusk, stopped", storyboardActive: true });
  const before = fake.posts.length;
  const generate = () => runtime.useAppStore.getState().generate();
  await generate();
  assert.equal(posted.length, 0, "no /api/runs and no classic request");
  assert.deepEqual(toasts, [{ message: "This model cannot run with the current settings, so nothing was sent", error: true }]);
  // Take it off, and the same entry reaches the product build's own stop: a credit model has no credit plan to be paid with yet.
  fillForm({ prompt: "a harbour at dusk, product build" });
  await generate();
  assert.equal(posted.length, 0, "this runtime is a product build: the credit model is stopped at the entry, not only at the button");
  assert.deepEqual(toasts, [{ message: "Credit quotes are not ready · cannot run yet", error: true }]);
  assert.equal(fake.posts.length, before);
  // The KIE lane is a credit row too (a saved selection can still point at it in a product build): the prompt's shortcut calls
  // `generate()` without asking the button, and the classic POST /generate must not go out.
  const requests: string[] = [];
  const asked = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(typeof input === "string" || input instanceof URL ? input : input.url));
    return asked(input, init);
  }) as typeof fetch;
  try {
    fillForm({ prompt: "a harbour at dusk, kie", provider: "kie", imageModel: "gpt-image-2-text-to-image", sizePreset: "1024x1024" });
    await generate();
  } finally {
    globalThis.fetch = asked;
  }
  assert.deepEqual(requests, [], "no request of any kind leaves for a KIE credit row in a product build");
  assert.equal(posted.length, 0);
  assert.deepEqual(toasts, [{ message: "Credit quotes are not ready · cannot run yet", error: true }]);
  // The user's own account is not stopped by either rule: its entry goes on to ask for a plan (the dialog is answered no).
  fillForm({ prompt: "a harbour at dusk, own account", provider: "oauth", imageModel: "gpt-6-luna", sizePreset: "1024x1024", storyboardActive: true });
  assert.deepEqual(runtime.createRouteOf(runtime.useAppStore.getState()).kind, "classic", "with the storyboard on it falls back to the classic request, as before");
});

test("MPW switched on with a model that rewrites prompts itself: the form runs the image step alone and says why", async () => {
  fillForm({ prompt: "a harbour at dusk, own rewrite", imageModel: "seedream-5-0-pro" });
  runtime.useMpwStore.setState({ enabled: true, engine: "codex", models: { codex: "fake-writer", claude: "", grok: "" },
    modelOptions: { codex: ["fake-writer"], claude: [], grok: [] }, connected: { codex: true, claude: false, grok: false }, statusKnown: true });
  const asked: any[] = [];
  const before = { fal: fake.posts.length, mpw: enhanceCalls };
  await run(user(asked));
  assert.deepEqual(asked[0].rows.map((row: any) => row.kind), ["image"]);
  assert.equal(enhanceCalls, before.mpw, "no prompt-writing step ran");
  assert.equal(fake.posts.length, before.fal + 1);
  assert.equal(String(fake.posts.at(-1)!.body.prompt).startsWith("ENHANCED: "), false);
  assert.equal(runtime.useMpwStore.getState().enabled, true, "the saved MPW choice is not rewritten");
  assert.ok(toasts.some((toast) => /rewrites prompts itself/.test(toast.message)), "the form says MPW was left out");
});
