import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiRequest } from "./_jobTrackingUiFixture.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { instantiateTemplate } from "../shared/workflow/templates.ts";

/**
 * "Open in workflow" turns the create form into the three nodes of `basic-image` and saves them as a session of their own. The
 * form and that graph are one workflow, so the plan the server makes for the form (a template run) and for the saved graph must be
 * one plan, one hash. This runs the app's real store against the real server (routes, ledger, planner, an empty isolated ledger
 * and database); only the provider is absent, because nothing here submits: every plan is a dry run, and opening a workflow sends
 * nothing at all.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-form-graph-parity-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { registerRunRoutes } = await import("../routes/runs.ts");
const { registerSessionRoutes } = await import("../routes/sessions.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const sessions = await import("../lib/sessionStore.ts");
const dbModule = await import("../lib/db.ts");

// The fixture replaces fetch and the timer functions while a test runs, which the global fetch cannot do without: this test reaches its
// own server on loopback with node:http.
let app: Server;
let base = "";

before(async () => {
  const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  registerSessionRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0d8AAAAASUVORK5CYII=";
function call(method: string, path: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  return new Promise((resolve, reject) => {
    const payload = body === null || body === undefined ? undefined : JSON.stringify(body);
    const request = httpRequest(`${base}${path}`, { method, headers: { ...headers, ...(payload === undefined ? {} : { "content-length": String(Buffer.byteLength(payload)) }) } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500, headers: { "content-type": "application/json" } })));
    });
    request.on("error", reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}
const forward = (request: UiRequest): Promise<Response> => {
  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => { headers[key] = value; });
  return call(request.method, `${url.pathname}${url.search}`, headers, request.body);
};
const ledgerRows = (): number[] => ["runs", "run_steps", "attempts"].map((table) => (dbModule.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
const posts = (f: JobTrackingUiFixture, path: string) => f.requests.filter((r) => r.method === "POST" && new URL(r.url).pathname === path);

/** The server the app talks to is the real one: a session the app creates is routed to by its own path from then on. */
function serveReal(f: JobTrackingUiFixture): void {
  f.route("POST", "/api/runs", forward);
  f.route("POST", "/api/mpw/prepare", () => { throw new Error("opening a workflow must not prepare MPW"); });
  f.route("POST", "/api/generate", () => { throw new Error("opening a workflow must not generate"); });
  f.route("POST", "/api/sessions", async (request) => {
    const response = await forward(request);
    const { session } = await response.clone().json() as { session: { id: string } };
    for (const [method, tail] of [["PUT", "/graph"], ["DELETE", ""], ["GET", ""]] as const) f.route(method, `/api/sessions/${session.id}${tail}`, forward);
    return response;
  });
}

interface FormOver { mpw?: boolean; references?: string[]; size?: string; provider?: string; imageModel?: string; prompt?: string }

function fillForm(f: JobTrackingUiFixture, over: FormOver = {}): void {
  // The fixture's window has an address but no history; the app writes the screen into the hash.
  const win = globalThis.window as unknown as { history?: unknown };
  win.history ??= { replaceState() {} };
  const size = over.size ?? "1024x1024";
  f.runtime.useMpwStore.setState({ enabled: over.mpw ?? false, engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } });
  f.runtime.useAppStore.setState({ locale: "en", uiMode: "classic", prompt: over.prompt ?? "a harbour at dusk", insertedPrompts: [],
    provider: (over.provider ?? "oauth") as never, imageModel: (over.imageModel ?? "gpt-6-luna") as never, imageToolModel: null, quality: "low", format: "png", moderation: "low",
    reasoningEffort: "low", webSearchEnabled: false, promptMode: "auto", count: 1, multimode: false, storyboardActive: false, providerUrlReference: null,
    referenceImages: over.references ?? [], selectedElementIds: [], videoModelSelected: false, activeGenerations: 0, inFlight: [],
    getResolvedSize() { return size; }, startInFlightPolling() {}, showToast() {} });
}

async function formPlan(f: JobTrackingUiFixture, requestId: string) {
  // Opening a workflow moved the app to the node screen; the form is asked about as it stands on its own screen.
  f.runtime.useAppStore.setState({ uiMode: "classic" });
  const route = f.runtime.createRouteOf(f.runtime.useAppStore.getState());
  assert.equal(route.kind, "template");
  const bindings = (route as { bindings: Record<string, unknown> }).bindings;
  const plan = await f.runtime.planTemplateRun({ template: { ...f.runtime.BASIC_IMAGE_TEMPLATE, bindings }, requestId });
  return { bindings, plan };
}

/** The dry run the node screen asks for the image node of the session that is open: the body `storeNodeRunPlan` builds. */
async function graphPlan(f: JobTrackingUiFixture, requestId: string, mode: "upstream" | "dirty" | "node") {
  const state = f.runtime.useAppStore.getState();
  const mpw = f.runtime.useMpwStore.getState();
  const body = { sessionId: state.activeSessionId!, graphVersion: state.activeSessionGraphVersion!, targets: ["image"], mode, requestId,
    settings: f.runtime.runSettingsOf(state, { engine: mpw.engine, models: { ...mpw.models } }, state.getResolvedSize()),
    nodeInputs: f.runtime.nodeInputsOf(state.graphNodes, ["image"]) };
  const response = await call("POST", "/api/runs", { "content-type": "application/json" }, { ...body, dryRun: true });
  assert.equal(response.status, 200, await response.clone().text());
  return await response.json() as { planHash: string; steps: Array<{ nodeType: string; inputHash: string; nodeId: string }>; provenance: { workflowHash: string } };
}

async function openFromForm(f: JobTrackingUiFixture, over?: FormOver) {
  serveReal(f);
  fillForm(f, over);
  const before = f.requests.length;
  await f.runtime.openCreateWorkflow();
  return { opened: f.requests.slice(before), state: f.runtime.useAppStore.getState() };
}

for (const mpw of [false, true]) {
  describe(`form-graph-parity-ui, MPW ${mpw ? "on" : "off"}`, () => {
    it("the form's plan and the plan of the graph it was opened as have one hash, in a fresh ledger", async () => {
      await withJobTrackingUi(async (f) => {
        const { opened, state } = await openFromForm(f, { mpw });
        // Opening is local: no run, no generation, no MPW. It created the session and saved the graph, and nothing else.
        assert.deepEqual(opened.map((r) => `${r.method} ${new URL(r.url).pathname.replace(/sessions\/[^/]+/, "sessions/:id")}`).sort(),
          ["POST /api/sessions", "PUT /api/sessions/:id/graph"]);
        assert.equal(posts(f, "/api/runs").length + posts(f, "/api/generate").length + posts(f, "/api/mpw/prepare").length, 0);
        // The MPW node is drawn only when the form's switch is on: without it the form is text -> image.
        assert.equal(state.graphNodes.length, mpw ? 3 : 2);
        // The form first, then the graph, back to back on an empty ledger (3.6): the two plans may not differ by reuse.
        const rows = ledgerRows();
        const form = await formPlan(f, `parity-form-${mpw}`);
        assert.equal(form.plan.steps.length, mpw ? 2 : 1, "the MPW step is in the plan when it is on");
        for (const mode of ["upstream", "node"] as const) {
          const graph = await graphPlan(f, `parity-graph-${mpw}-${mode}`, mode);
          assert.equal(graph.planHash, form.plan.planHash, `${mode}: one plan, one hash`);
          assert.deepEqual(graph.steps.map((s) => s.inputHash), form.plan.steps.map((s) => s.inputHash));
          assert.deepEqual(graph.steps.map((s) => s.nodeType), form.plan.steps.map((s) => s.nodeType));
        }
        assert.deepEqual(ledgerRows(), rows, "a dry run writes nothing to the ledger");
        // The control: the hash is not the same for everything. A different prompt is a different plan, for the form and for the graph.
        const other = await formPlan(f, `parity-other-${mpw}`);
        const store = f.runtime.useAppStore;
        store.setState({ prompt: "a quarry at noon" });
        const changed = await formPlan(f, `parity-changed-${mpw}`);
        store.setState({ prompt: other.bindings.prompt as string });
        assert.notEqual(changed.plan.planHash, other.plan.planHash);
        store.setState({ graphNodes: store.getState().graphNodes.map((n) => n.id === "text" ? { ...n, data: { ...n.data, prompt: "a quarry at noon" } } : n) });
        store.getState().scheduleGraphSave();
        await f.runtime.useAppStore.getState().flushGraphSave("manual");
        const edited = await graphPlan(f, `parity-edited-${mpw}`, "upstream");
        assert.equal(edited.planHash, changed.plan.planHash, "the edited graph and the form with that prompt agree too");
      });
    });

    it("with a reference, the same hash: the app holds the image for the node, the form sends it as a binding", async () => {
      await withJobTrackingUi(async (f) => {
        const { state } = await openFromForm(f, { mpw, references: [PNG] });
        assert.deepEqual(state.graphNodes.find((n) => n.id === "image")!.data.referenceImages, [PNG]);
        const form = await formPlan(f, `parity-ref-form-${mpw}`);
        const graph = await graphPlan(f, `parity-ref-graph-${mpw}`, "upstream");
        assert.equal(graph.planHash, form.plan.planHash);
      });
    });
  });
}

describe("what the nodes carry stands on its own", () => {
  it("the panel changing after the workflow was opened does not change the graph's plan: the nodes hold the form's values", async () => {
    await withJobTrackingUi(async (f) => {
      await openFromForm(f, { mpw: true });
      const store = f.runtime.useAppStore;
      const before = await graphPlan(f, "carry-before", "upstream");
      store.setState({ quality: "high", format: "webp", moderation: "auto", reasoningEffort: "high", promptMode: "direct", webSearchEnabled: true, getResolvedSize: () => "1536x1024" });
      const after = await graphPlan(f, "carry-after", "upstream");
      assert.equal(after.planHash, before.planHash);
    });
  });

  // The lane with its own image tool option. (The Grok lane is not planned without a sign-in, which this fixture does not have.)
  for (const lane of [{ provider: "api", imageModel: "gpt-5.5" }]) {
    it(`the lane ${lane.provider} keeps the form's plan too`, async () => {
      await withJobTrackingUi(async (f) => {
        await openFromForm(f, lane);
        const form = await formPlan(f, `lane-form-${lane.provider}`);
        const graph = await graphPlan(f, `lane-graph-${lane.provider}`, "upstream");
        assert.equal(graph.planHash, form.plan.planHash);
      });
    });
  }
});

describe("the round trip", () => {
  const BINDINGS = { prompt: "a harbour at dusk", mpwEnabled: true, mpwEngine: "claude", mpwModel: "claude-x", provider: "api", model: "gpt-5.5", size: "1536x1024", quality: "high",
    format: "jpeg", moderation: "auto", imageToolModel: "gpt-image-2.5-sunburst", reasoningEffort: "medium", webSearchEnabled: true, promptMode: "direct" };

  it("bindings -> canvas -> workflow carries the template's parameters, and the canvas reads back as the same bindings", async () => {
    await withJobTrackingUi(async (f) => {
      const { toCanvasGraph, bindingsOfCanvas, isBasicImageShape } = f.runtime;
      for (const bindings of [BINDINGS, { prompt: "p", mpwEnabled: false, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", promptMode: "auto" },
        { ...BINDINGS, references: [PNG, PNG] },
        // The lane that binds no image option: its image node has no requestOptions at all.
        { prompt: "p", mpwEnabled: false, provider: "gemini-api", model: "nano-banana-pro", size: "1024x1024", promptMode: "auto" }]) {
        const canvas = toCanvasGraph(bindings);
        assert.equal(isBasicImageShape(canvas), true);
        assert.deepEqual(bindingsOfCanvas(canvas), bindings);
        const instanced = bindings.mpwEnabled === true;
        assert.equal(canvas.nodes.some((n) => n.id === "mpw"), instanced, "the MPW node is drawn only with the switch on");
        // The way the app saves a node (references stay in the browser) and the server hands it back.
        const saved = JSON.parse(JSON.stringify({ nodes: canvas.nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y, type: n.type, data: { ...n.data, referenceImages: undefined } })),
          edges: canvas.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, data: { sourceHandle: e.sourceHandle, targetHandle: e.targetHandle } })) }));
        const workflow = canvasGraphToWorkflow(saved);
        const { references: _refs, ...own } = bindings as Record<string, unknown>;
        const instance = instantiateTemplate("basic-image", 1, own);
        for (const node of instance.workflow.nodes) {
          const made = workflow.nodes.find((n) => n.id === node.id)!;
          if (node.id === "mpw" && !instanced) { assert.equal(made, undefined, "a node the canvas did not draw"); continue; }
          assert.equal(made.type, node.type, node.id);
          // The canvas card keeps an empty `prompt` of its own on the MPW and image nodes; nothing reads it behind a prompt edge.
          const { prompt: inert, ...params } = made.params as Record<string, unknown>;
          // The canvas node does not carry the switch itself: wired up is what "on" means, and nothing reads the field.
          const { mpwEnabled: _switch, ...withoutSwitch } = node.params as Record<string, unknown>;
          assert.deepEqual(node.id === "text" ? made.params : params, node.id === "mpw" ? withoutSwitch : node.params, `params of ${node.id}`);
          if (node.id === "mpw") assert.equal(Object.hasOwn(made.params, "mpwEnabled"), false, "the canvas node has no MPW switch of its own");
          if (node.id !== "text") assert.equal(inert, "");
        }
        if (instanced) {
          assert.deepEqual(workflow.edges.map((e) => [e.from, e.to, e.index]), instance.workflow.edges.map((e) => [e.from, e.to, e.index]));
        } else {
          // The template reaches the image through MPW; the canvas without that node goes straight from text to the image's prompt.
          assert.deepEqual(instance.workflow.edges.filter((e) => e.from.node === "mpw").map((e) => [e.from.node, e.to.node]), [["mpw", "image"]]);
          assert.deepEqual(workflow.edges.map((e) => [e.from, e.to, e.index]), [[{ node: "text", port: "text" }, { node: "image", port: "prompt" }, 0]]);
        }
      }
    });
  });

  it("a canvas that is not the shape of basic-image, or holds what the form cannot, is not a form", async () => {
    await withJobTrackingUi(async (f) => {
      const { toCanvasGraph, bindingsOfCanvas, isBasicImageShape, formBannerOf } = f.runtime;
      const canvas = toCanvasGraph(BINDINGS);
      assert.equal(isBasicImageShape({ nodes: canvas.nodes.slice(1), edges: canvas.edges.slice(1) }), false, "a node missing");
      assert.equal(isBasicImageShape({ nodes: [...canvas.nodes, { ...canvas.nodes[2]!, id: "image2" }], edges: canvas.edges }), false, "a node added");
      assert.equal(isBasicImageShape({ nodes: canvas.nodes, edges: [canvas.edges[0]!, { ...canvas.edges[1]!, source: "text" }] }), false, "wired differently");
      // The two-node canvas (the form's MPW switch off) has the same three ways of not being the shape.
      const plain = toCanvasGraph({ ...BINDINGS, mpwEnabled: false });
      assert.equal(isBasicImageShape(plain), true, "the two-node canvas is a shape too");
      assert.equal(isBasicImageShape({ nodes: plain.nodes.slice(1), edges: plain.edges.slice(1) }), false, "a node missing");
      assert.equal(isBasicImageShape({ nodes: [...plain.nodes, { ...plain.nodes[1]!, id: "image2" }], edges: plain.edges }), false, "a node added");
      assert.equal(isBasicImageShape({ nodes: plain.nodes, edges: [{ ...plain.edges[0]!, targetHandle: "image-input" }] }), false, "wired differently");
      // An older node that still carries the switch turned off: the canvas is the shape, and it reads back as off (it would not be billed).
      const off = { nodes: canvas.nodes.map((n) => n.id === "mpw" ? { ...n, data: { ...n.data, mpwEnabled: false } } : n), edges: canvas.edges };
      assert.equal(isBasicImageShape(off), true, "a saved node's own switch does not change the shape");
      assert.deepEqual(bindingsOfCanvas(off), { ...BINDINGS, mpwEnabled: false });
      // Ids are free: the shape is judged by what the nodes are.
      const renamed = { nodes: canvas.nodes.map((n) => ({ ...n, id: `x_${n.id}` })), edges: canvas.edges.map((e) => ({ ...e, id: `x_${e.id}`, source: `x_${e.source}`, target: `x_${e.target}` })) };
      assert.deepEqual(bindingsOfCanvas(renamed), BINDINGS);
      const withPreset = { nodes: canvas.nodes.map((n) => n.id === "image" ? { ...n, data: { ...n.data, workflowDraft: { ...n.data.workflowDraft!, presetIds: ["cinematic"] } } } : n), edges: canvas.edges };
      assert.equal(bindingsOfCanvas(withPreset), null);
      assert.equal(formBannerOf(canvas, false), "same");
      assert.equal(formBannerOf(withPreset, true), "changed");
      assert.equal(formBannerOf(withPreset, false), null);
    });
  });

  it("opening the form from the graph puts its values into the form and submits nothing", async () => {
    await withJobTrackingUi(async (f) => {
      serveReal(f);
      fillForm(f, { mpw: false });
      f.runtime.useAppStore.setState({ graphNodes: f.runtime.toCanvasGraph(BINDINGS).nodes, graphEdges: f.runtime.toCanvasGraph(BINDINGS).edges });
      f.runtime.useMpwStore.setState({ connected: { codex: true, claude: true, grok: true }, modelOptions: { codex: ["gpt-6-luna"], claude: ["claude-x"], grok: ["grok-x"] } });
      const before = f.requests.length;
      assert.equal(f.runtime.openFormFromGraph(), true);
      assert.equal(f.requests.length, before, "no request");
      const state = f.runtime.useAppStore.getState();
      assert.equal(state.prompt, BINDINGS.prompt);
      assert.equal(state.quality, "high");
      assert.equal(state.promptMode, "direct");
      assert.equal(f.runtime.useMpwStore.getState().engine, "claude");
      assert.equal(f.runtime.useMpwStore.getState().enabled, true);
    });
  });
});

void sessions;

describe("opening the form from the graph, the cases that are not the plain one", () => {
  const GROK = { prompt: "a harbour at dusk", mpwEnabled: false, provider: "grok", model: "grok-imagine-image-2.0", size: "grok:4:5:1k", promptMode: "auto" };

  /** The graph is on the node screen, the form is as `fillForm` left it. */
  function showGraph(f: JobTrackingUiFixture, bindings: Record<string, unknown>, over: FormOver = {}) {
    serveReal(f);
    fillForm(f, over);
    const canvas = f.runtime.toCanvasGraph(bindings);
    f.runtime.useAppStore.setState({ graphNodes: canvas.nodes, graphEdges: canvas.edges });
    f.runtime.useMpwStore.setState({ connected: { codex: true, claude: true, grok: true }, modelOptions: { codex: ["gpt-6-luna"], claude: ["claude-x"], grok: ["grok-x"] } });
    return canvas;
  }

  for (const [size, aspect, resolution] of [["grok:4:5:1k", "4:5", "1k"], ["grok:16:9:2k", "16:9", "2k"], ["grok:1:1:1k", "1:1", "1k"], ["grok:auto:1k", "auto", "1k"]] as const) {
    it(`a Grok size ${size} comes back to the form as ${aspect} at ${resolution}`, async () => {
      await withJobTrackingUi(async (f) => {
        const toasts: Array<{ message: string; error: boolean }> = [];
        showGraph(f, { ...GROK, size }, { prompt: "" });
        f.runtime.useAppStore.setState({ showToast(message: string, error?: boolean) { toasts.push({ message, error: Boolean(error) }); } });
        assert.equal(f.runtime.openFormFromGraph(), true);
        const state = f.runtime.useAppStore.getState();
        assert.deepEqual([state.provider, state.grokAspectRatio, state.grokResolution], ["grok", aspect, resolution]);
        // What the form would send is the size the graph had.
        assert.equal(f.runtime.getResolvedSizeImpl(() => state), size);
        assert.equal(toasts.at(-1)?.error, false, "nothing was left out");
      });
    });
  }

  it("a canvas on a lane the template does not take is not a form, and says so", async () => {
    await withJobTrackingUi(async (f) => {
      const { toCanvasGraph, bindingsOfCanvas, formBannerOf } = f.runtime;
      for (const provider of ["comfy", "nai", "kie"]) {
        const canvas = toCanvasGraph({ ...GROK, provider, model: "m", size: "1024x1024" });
        assert.equal(bindingsOfCanvas(canvas), null, provider);
        assert.equal(formBannerOf(canvas, true), "changed");
        assert.equal(formBannerOf(canvas, false), null);
      }
      assert.deepEqual(bindingsOfCanvas(toCanvasGraph(GROK)), GROK, "the Grok lane is one the template takes");
    });
  });

  it("a form that holds other input is not overwritten; one that holds the same values, or nothing, is taken", async () => {
    await withJobTrackingUi(async (f) => {
      const toasts: Array<{ message: string; error: boolean }> = [];
      const canvasBindings = { prompt: "a harbour at dusk", mpwEnabled: false, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", promptMode: "auto", references: [PNG] };
      showGraph(f, canvasBindings, { prompt: "my own words", references: [] });
      const store = f.runtime.useAppStore;
      store.setState({ showToast(message: string, error?: boolean) { toasts.push({ message, error: Boolean(error) }); } });
      assert.equal(f.runtime.openFormFromGraph(), false, "a different prompt is not replaced");
      assert.equal(store.getState().prompt, "my own words");
      assert.equal(toasts.at(-1)?.error, true);
      store.setState({ prompt: "", referenceImages: [PNG, PNG] });
      assert.equal(f.runtime.openFormFromGraph(), false, "other references are not dropped");
      assert.equal(store.getState().referenceImages.length, 2);
      store.setState({ prompt: "a harbour at dusk", referenceImages: [PNG] });
      assert.equal(f.runtime.openFormFromGraph(), true, "the same values are already there");
      store.setState({ prompt: "", referenceImages: [] });
      assert.equal(f.runtime.openFormFromGraph(), true, "an empty form takes the graph's");
      assert.deepEqual([store.getState().prompt, store.getState().referenceImages], ["a harbour at dusk", [PNG]]);
    });
  });

  it("an image node that is running or held by the ledger keeps the graph from opening as a form", async () => {
    await withJobTrackingUi(async (f) => {
      const toasts: Array<{ message: string; error: boolean }> = [];
      const canvas = showGraph(f, { prompt: "p", mpwEnabled: false, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", promptMode: "auto" }, { prompt: "" });
      const store = f.runtime.useAppStore;
      store.setState({ showToast(message: string, error?: boolean) { toasts.push({ message, error: Boolean(error) }); } });
      const withImage = (data: Record<string, unknown>) => canvas.nodes.map((n) => n.id === "image" ? { ...n, data: { ...n.data, ...data } } : n);
      for (const data of [{ status: "pending" }, { status: "reconciling" }, { ledgerHold: { requestId: "r", runId: "x", attemptId: "a", state: "unknown", stage: null, reasonCode: null, reconcilable: true } }]) {
        store.setState({ graphNodes: withImage(data) });
        assert.equal(f.runtime.openFormFromGraph(), false, JSON.stringify(data));
        assert.equal(toasts.at(-1)?.error, true);
      }
      assert.equal(store.getState().uiMode, "classic", "the screen did not change");
      store.setState({ graphNodes: withImage({ status: "ready" }) });
      assert.equal(f.runtime.openFormFromGraph(), true, "a finished node does not hold the wish");
    });
  });

  it("a value the form cannot take is named in the toast: here the MPW step of a graph whose account is not connected", async () => {
    await withJobTrackingUi(async (f) => {
      const toasts: Array<{ message: string; error: boolean }> = [];
      showGraph(f, { prompt: "p", mpwEnabled: true, mpwEngine: "claude", mpwModel: "claude-x", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", promptMode: "auto" }, { prompt: "" });
      f.runtime.useMpwStore.setState({ connected: { codex: false, claude: false, grok: false } });
      f.runtime.useAppStore.setState({ locale: "en", showToast(message: string, error?: boolean) { toasts.push({ message, error: Boolean(error) }); } });
      assert.equal(f.runtime.openFormFromGraph(), true);
      assert.equal(toasts.at(-1)?.error, true);
      assert.match(toasts.at(-1)!.message, /prompt polishing/i, "the toast says which setting was left out");
      assert.equal(f.runtime.useMpwStore.getState().enabled, false, "the form did not turn MPW on");
    });
  });
});
