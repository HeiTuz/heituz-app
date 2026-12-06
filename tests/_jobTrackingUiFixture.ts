import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";

export type JobTrackingUiRuntime = typeof import("../ui/src/store/useAppStore.ts")
  & typeof import("../ui/src/store/storeInflightImpl.ts")
  & typeof import("../ui/src/store/storeHelpers.ts")
  & typeof import("../ui/src/store/storeVideoImpl.ts")
  & typeof import("../ui/src/store/storeSettingsImpl.ts")
  & typeof import("../ui/src/store/storeAssetGenImpl.ts")
  & typeof import("../ui/src/store/storeGraphSave.ts")
  & typeof import("../ui/src/store/storeNodeGenImpl.ts")
  & typeof import("../ui/src/lib/splitNodeKind.ts")
  & typeof import("../ui/src/lib/splitNodeRunGuard.ts")
  & typeof import("../ui/src/lib/segments.ts")
  & typeof import("../ui/src/lib/railNavigate.ts")
  & typeof import("../ui/src/lib/api-core.ts")
  & typeof import("../ui/src/lib/errorCodes.ts")
  & typeof import("../ui/src/lib/errorHandler.ts")
  & typeof import("../ui/src/lib/sseStreamError.ts")
  & typeof import("../ui/src/lib/nodeErrorInfo.ts")
  & typeof import("../ui/src/lib/videoExtendStream.ts")
  & typeof import("../ui/src/lib/lanSession.ts")
  & typeof import("../ui/src/lib/eventChannel.ts")
  & typeof import("../ui/src/store/mpwStore.ts")
  & typeof import("../ui/src/store/prepareMpwGeneration.ts")
  & typeof import("../ui/src/store/prepareWorkflowPrompt.ts")
  & typeof import("../ui/src/lib/mpwPreferences.ts")
  & typeof import("../ui/src/lib/imageOptionSupport.ts")
  & typeof import("../ui/src/store/storeRunContext.ts")
  & typeof import("../ui/src/lib/basicImageCanvas.ts")
  & typeof import("../ui/src/store/openCreateWorkflow.ts")
  & typeof import("../ui/src/store/openFormFromGraph.ts")
  & typeof import("../ui/src/lib/reuseNodeTemplate.ts")
  & typeof import("../ui/src/lib/nodeRefStorage.ts")
  & typeof import("../ui/src/lib/nodeImageOptions.ts")
  & typeof import("../ui/src/lib/nodeModelChange.ts")
  & typeof import("../ui/src/lib/nodeExecutionConsent.ts")
  & typeof import("../ui/src/lib/resultActions/run.ts")
  & typeof import("../ui/src/lib/continueFromItem.ts")
  & typeof import("../ui/src/store/storePersistence.ts")
  & typeof import("../ui/src/lib/nodeRunPlan.ts")
  & typeof import("../ui/src/lib/api-runs.ts")
  & typeof import("../ui/src/store/storeNodeRunPlan.ts")
  & typeof import("../ui/src/store/storeDirtyPreview.ts")
  & typeof import("../ui/src/store/dirtyPreviewStore.ts")
  & typeof import("../ui/src/lib/dirtyPreview.ts")
  & typeof import("../ui/src/store/storeClassicHold.ts")
  & typeof import("../ui/src/store/storeHoldDismiss.ts")
  & typeof import("../ui/src/store/holdUndoState.ts")
  & typeof import("../ui/src/lib/classicHold.ts")
  & typeof import("../ui/src/lib/canceledInDoubt.ts")
  & typeof import("../ui/src/lib/navigate.ts")
  & typeof import("../ui/src/lib/confirmQueue.ts")
  & typeof import("../ui/src/lib/nodeInputCount.ts")
  & typeof import("../ui/src/lib/imageInputSlots.ts")
  & typeof import("../ui/src/lib/planDontAsk.ts")
  & typeof import("../ui/src/lib/runPlanDialogModel.ts")
  & typeof import("../ui/src/lib/referenceLimits.ts")
  & typeof import("../ui/src/store/storeFormRun.ts")
  & typeof import("../ui/src/store/storeGenerateEntryImpl.ts")
  & typeof import("../ui/src/store/mpwEntryGuard.ts")
  & typeof import("../ui/src/store/formRunState.ts")
  & typeof import("../ui/src/lib/basicImageForm.ts")
  & typeof import("../ui/src/lib/templateHolds.ts")
  & typeof import("../ui/src/lib/api-template-runs.ts")
  & typeof import("../ui/src/store/storeReview.ts")
  & typeof import("../ui/src/lib/reviewHold.ts")
  & typeof import("../ui/src/store/settingsRestore.ts")
  & typeof import("../ui/src/store/editAgain.ts")
  & typeof import("../ui/src/store/reattachFlow.ts")
  & typeof import("../ui/src/store/applyFormBindings.ts")
  & typeof import("../ui/src/lib/resultReference.ts")
  & typeof import("../ui/src/lib/restoreModel.ts")
  & typeof import("../ui/src/lib/restoreSource.ts")
  & typeof import("../ui/src/lib/heldResult.ts")
  & typeof import("../ui/src/lib/editAgainModel.ts")
  & typeof import("../ui/src/store/promptFocus.ts")
  & typeof import("../ui/src/components/composer/attachDroppedResult.ts")
  & typeof import("../ui/src/store/createVisibleImage.ts")
  & typeof import("../ui/src/store/storeHistoryImpl.ts")
  & typeof import("../ui/src/store/storeEditSession.ts")
  & typeof import("../ui/src/store/workTarget.ts")
  & typeof import("../ui/src/lib/leaveGuard.ts")
  & typeof import("../ui/src/store/storeHistoryRefresh.ts")
  & typeof import("../ui/src/i18n/translate.ts")
  & typeof import("../ui/src/lib/nodeStudioGraph.ts")
  & typeof import("../ui/src/lib/stylingNode.ts")
  & typeof import("../ui/src/lib/stylingModel.ts")
  & typeof import("../ui/src/lib/stylingProblems.ts")
  & typeof import("../ui/src/lib/stylingRefine.ts")
  & typeof import("../ui/src/lib/promptInsertTarget.ts")
  & typeof import("../ui/src/lib/nodeCompatibility.ts")
  & typeof import("../ui/src/lib/grokVideoNode.ts");

export interface UiRequest {
  url: string; method: string; body: unknown; headers: Headers;
  signal: AbortSignal | null;
  /**
   * For POST /api/runs: the values a completion event for the first target is made of, read from the submission body
   * (`settings`, `nodeInputs`) and the node's saved prompt. This is not a provider request: the app no longer builds one,
   * the engine builds it from the saved graph. It lets a test emit `done`/`error` for the run it just saw submitted.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  node?: Record<string, any>;
}
/** The body the app posts to start a run (the whole contract: no provider request, no snapshot). */
export interface RunSubmissionBody {
  sessionId: string; graphVersion: number; targets: string[]; mode: "node" | "upstream" | "dirty"; requestId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  settings?: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  nodeInputs?: Record<string, Record<string, any>>;
  upstreamReuse?: string; reuse?: string; spendCap?: number; supersedesAttemptId?: string;
}
export interface UiDeferred<T> {
  promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void;
}
type Timer = { kind: "interval" | "timeout"; delay: number; callback: () => void | Promise<void> };
export interface JobTrackingUiFixture {
  runtime: JobTrackingUiRuntime;
  requests: UiRequest[];
  storage: MapStorage;
  timers: Map<number, Timer>;
  ledger: { violations: string[]; events: string[]; canceledTimers: number; disposedListeners: number };
  route(method: string, pathname: string, handler: (request: UiRequest) => Response | Promise<Response>): void;
  openStream(): void;
  emit(event: string, data: Record<string, unknown>, lastEventId?: string): void;
  transportError(): void;
  runTimer(id: number): Promise<void>;
  setNow(value: number): void;
  defer<T>(): UiDeferred<T>;
  track<T>(work: Promise<T>): Promise<T>;
  /**
   * The snapshot the engine builds with a request and returns in the run view (`steps[].clientSnapshot`), in the shape it
   * builds it: the request without its reference images, a sha-256 per reference, and the MPW choices of the prompt chain.
   */
  engineSnapshot(request: UiRequest, mpw?: unknown[]): Promise<{ request: Record<string, unknown>; referenceDigests: string[]; mpw: unknown[] }>;
  /** A run view of what the app submitted, as `GET /api/runs?requestId=<id>` returns it: the prompt steps in `mpw`, then the image step. */
  engineRunView(request: UiRequest, options?: { state?: string; mpw?: unknown[]; promptSteps?: Array<Record<string, unknown>> }): Promise<Record<string, unknown>>;
  /** Answer `GET /api/runs?requestId=<id>` with the run view of a run this fixture saw submitted; any other query gets no run. */
  serveEngineRuns(options?: { mpw?: unknown[]; promptSteps?: Array<Record<string, unknown>> }): void;
}

class MapStorage implements Storage {
  readonly values = new Map<string, string>([["imggen2.browserId", "wp07-fixture"]]);
  readonly writes: Array<[string, string]> = [];
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.writes.push([key, value]); this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
  seed(key: string, value: unknown) { this.values.set(key, JSON.stringify(value)); }
}

// One compiled runtime per build environment; `{}` is the product build every test uses unless it switches a flag.
const bundles = new Map<string, Promise<string>>();
let instance = 0;
export async function loadJobTrackingUiRuntime(buildEnv: Readonly<Record<string, string>> = {}): Promise<JobTrackingUiRuntime> {
  try {
    const key = JSON.stringify(buildEnv);
    let bundle = bundles.get(key);
    if (!bundle) { bundle = compileRuntime(buildEnv); bundles.set(key, bundle); }
    const source = await bundle;
    return await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#wp07-${instance++}`);
  } catch (error) {
    throw new Error(`WP07 runtime: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function compileRuntime(buildEnv: Readonly<Record<string, string>>): Promise<string> {
  try {
    const modules = [
      "store/useAppStore", "store/storeInflightImpl", "store/storeHelpers",
      "store/storeVideoImpl", "store/storeSettingsImpl", "store/storeAssetGenImpl",
      "store/storeGraphSave", "store/storeNodeGenImpl", "lib/splitNodeKind", "lib/splitNodeRunGuard", "lib/segments",
      "lib/api-core", "lib/errorCodes", "lib/errorHandler", "lib/sseStreamError", "lib/nodeErrorInfo", "lib/eventChannel",
      "lib/videoExtendStream", "lib/lanSession", "store/mpwStore",
      "store/prepareMpwGeneration", "store/prepareWorkflowPrompt", "lib/mpwPreferences", "lib/imageOptionSupport", "store/storeRunContext", "lib/basicImageCanvas", "store/openCreateWorkflow", "store/openFormFromGraph", "lib/reuseNodeTemplate", "lib/nodeRefStorage", "lib/nodeImageOptions", "lib/nodeModelChange", "lib/nodeExecutionConsent", "lib/continueFromItem", "store/storePersistence",
      "lib/nodeRunPlan", "lib/api-runs", "store/storeNodeRunPlan", "store/storeDirtyPreview", "store/dirtyPreviewStore", "lib/dirtyPreview", "store/storeClassicHold", "store/storeHoldDismiss", "store/holdUndoState", "lib/classicHold", "lib/canceledInDoubt", "lib/navigate", "lib/railNavigate", "lib/confirmQueue", "lib/nodeInputCount", "lib/imageInputSlots", "lib/planDontAsk", "lib/runPlanDialogModel", "lib/referenceLimits",
      "store/storeFormRun", "store/storeGenerateEntryImpl", "store/mpwEntryGuard", "store/formRunState", "lib/basicImageForm", "lib/templateHolds", "lib/api-template-runs", "store/storeReview", "lib/reviewHold",
      "lib/resultActions/run", "store/settingsRestore", "store/editAgain", "store/reattachFlow", "store/applyFormBindings", "lib/resultReference", "lib/restoreModel", "lib/restoreSource", "lib/heldResult", "lib/editAgainModel", "store/promptFocus", "components/composer/attachDroppedResult",
      "store/createVisibleImage", "store/storeHistoryImpl", "store/storeEditSession", "store/workTarget", "lib/leaveGuard", "store/storeHistoryRefresh", "lib/nodeStudioGraph",
      "lib/stylingNode", "lib/stylingModel", "lib/stylingProblems", "lib/stylingRefine", "lib/promptInsertTarget", "lib/nodeCompatibility", "lib/grokVideoNode",
      "i18n/translate",
    ];
    const result = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)),
        contents: modules.map((name) => `export * from './ui/src/${name}.ts';`).join("\n") },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": JSON.stringify({ DEV: false, PROD: true, MODE: "production", BASE_URL: "/", ...buildEnv }),
        "process.env.NODE_ENV": '"production"' },
    });
    return result.outputFiles[0].text;
  } finally { stop(); }
}

function createControls() {
  const storage = new MapStorage();
  const requests: UiRequest[] = [];
  const timers = new Map<number, Timer>();
  const ledger = { violations: [] as string[], events: [] as string[], canceledTimers: 0, disposedListeners: 0 };
  const routes = new Map<string, (request: UiRequest) => Response | Promise<Response>>();
  // By default the execution ledger knows no run: node recovery then falls back to history matching.
  routes.set("GET /api/runs", () => Response.json({ runs: [] }));
  routes.set("GET /api/runs/holds", () => Response.json({ holds: [] }));
  // A plan that spends credits asks the credit plan first (P6b); the server without a source answers "unavailable".
  routes.set("GET /api/credit-plan", () => Response.json({ state: "unavailable" }));
  const pending = new Set<Promise<unknown>>();
  const releases = new Set<() => void>();
  let now = 1_000_000, nextTimer = 0;
  // Set once the app runtime is loaded: the saved prompt of a node, which the engine would send as the image prompt of a plain node.
  const hooks: { nodePrompt: (id: string) => string | undefined } = { nodePrompt: () => undefined };
  function deny(message: string): never { ledger.violations.push(message); throw new Error(message); }
  function track<T>(work: Promise<T>): Promise<T> {
    pending.add(work);
    void work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  }
  function defer<T>(): UiDeferred<T> {
    let resolve!: (value: T) => void, reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    const release = () => reject(new Error("WP07 fixture teardown"));
    releases.add(release);
    void promise.then(() => releases.delete(release), () => releases.delete(release));
    return { promise, resolve, reject };
  }
  function schedule(kind: Timer["kind"], callback: Timer["callback"], delay = 0): number {
    const id = ++nextTimer;
    timers.set(id, { kind, delay, callback }); ledger.events.push(`timer:add:${kind}:${id}:${delay}`);
    return id;
  }
  function cancel(id: number) { timers.delete(id); ledger.events.push(`timer:remove:${id}`); }
  async function runTimer(id: number): Promise<void> {
    try {
      const timer = timers.get(id);
      if (!timer) return deny(`Unknown timer ${id}`);
      if (timer.kind === "timeout") timers.delete(id);
      await track(Promise.resolve(timer.callback()));
    } catch (error) { throw error; }
  }
  return { storage, requests, timers, ledger, routes, pending, releases, deny, track, defer,
    nodePrompt: (id: string) => hooks.nodePrompt(id), setNodePrompt: (fn: (id: string) => string | undefined) => { hooks.nodePrompt = fn; },
    schedule, cancel, runTimer, setNow: (value: number) => { now = value; }, now: () => now };
}
type Controls = ReturnType<typeof createControls>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function completionValues(run: RunSubmissionBody, nodePrompt: (id: string) => string | undefined): Record<string, any> {
  const target = run.targets[0]!, settings = run.settings ?? {}, input = run.nodeInputs?.[target] ?? {};
  return {
    requestId: run.requestId, provider: settings.provider, model: settings.model, size: input.size ?? settings.size,
    quality: settings.quality, format: settings.format, moderation: settings.moderation,
    prompt: nodePrompt(target) ?? `prompt of ${target}`,
    ...(input.references ? { references: input.references } : {}),
    parentNodeId: input.parentNodeId ?? null,
  };
}

function controlledFetch(c: Controls): typeof fetch {
  return async (input, init) => {
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://wp07.invalid");
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const request: UiRequest = { url: url.href, method, body: null,
        headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
        signal: init?.signal ?? (input instanceof Request ? input.signal : null) };
      c.requests.push(request);
      const handler = c.routes.get(`${method} ${url.pathname}`);
      if (url.origin !== "http://wp07.invalid" || !handler) c.deny(`Denied ${method} ${url.href}`);
      const rawBody = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
      request.body = typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : rawBody;
      // A template run (the create form) names no node: there is no node completion to prepare for it.
      if (method === "POST" && url.pathname === "/api/runs" && !(request.body as { template?: unknown } | null)?.template) request.node = completionValues(request.body as RunSubmissionBody, c.nodePrompt);
      return await c.track(Promise.resolve(handler!(request)));
    } catch (error) { throw error; }
  };
}

function streamControls(c: Controls) {
  const sources: ControlledSource[] = [];
  class ControlledSource {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2;
    readyState = 0;
    onopen: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    constructor(readonly url: string) {
      const parsed = new URL(url, "http://wp07.invalid");
      if (parsed.origin !== "http://wp07.invalid" || parsed.pathname !== "/api/events") c.deny(`Denied EventSource ${url}`);
      sources.push(this); c.ledger.events.push(`stream:create:${url}`);
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const listeners = this.listeners.get(type) ?? new Set();
      listeners.add(listener); this.listeners.set(type, listeners); c.ledger.events.push(`listener:add:${type}`);
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      this.listeners.get(type)?.delete(listener); c.ledger.events.push(`listener:remove:${type}`);
    }
    close() { this.readyState = 2; c.ledger.events.push("stream:close"); }
    dispatch(event: Event) {
      for (const listener of this.listeners.get(event.type) ?? []) {
        if (typeof listener === "function") listener(event); else listener.handleEvent(event);
      }
      if (event.type === "error") this.onerror?.(event);
    }
  }
  const current = () => sources.filter((source) => source.readyState !== 2).at(-1);
  return { ControlledSource, sources,
    openStream() {
      const source = current() ?? c.deny("No EventSource to open");
      source.readyState = 1; source.onopen?.(new Event("open")); c.ledger.events.push("stream:open");
    },
    emit(event: string, data: Record<string, unknown>, lastEventId = "") {
      const source = current() ?? c.deny("No EventSource for data");
      source.dispatch(new MessageEvent(event, { data: JSON.stringify(data), lastEventId }));
    },
    transportError() { (current() ?? c.deny("No EventSource for transport error")).dispatch(new Event("error")); },
  };
}

function installGlobals(c: Controls, streams: ReturnType<typeof streamControls>): () => void {
  const timerGlobals = {
    setTimeout: (cb: Timer["callback"], ms?: number) => c.schedule("timeout", cb, ms),
    setInterval: (cb: Timer["callback"], ms?: number) => c.schedule("interval", cb, ms),
    clearTimeout: c.cancel, clearInterval: c.cancel,
  };
  class DeniedTransport { constructor() { c.deny("Unassigned browser transport"); } }
  const globals = { ...timerGlobals, localStorage: c.storage, sessionStorage: new MapStorage(),
    fetch: controlledFetch(c), EventSource: streams.ControlledSource,
    WebSocket: DeniedTransport, XMLHttpRequest: DeniedTransport,
    // Node's own navigator follows the shell's LANG; the UI picks its language from it, so pin the English baseline.
    navigator: { language: "en-US", languages: ["en-US"] },
    // The ui layer's astryx modules ask for a frame callback when they load. Nothing is drawn here, so none ever comes.
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined,
    window: Object.assign(new EventTarget(), timerGlobals, { location: new URL("http://wp07.invalid") }) };
  const originals = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const originalNow = Date.now;
  Date.now = c.now;
  return () => {
    Date.now = originalNow;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  };
}

async function teardown(c: Controls, streams: ReturnType<typeof streamControls>, runtime?: JobTrackingUiRuntime) {
  try {
    for (const release of c.releases) release();
    if (c.pending.size) {
      c.setNow(c.now() + (runtime?.JOB_STREAM_TIMEOUT_MS ?? 10_000));
      for (const [id, timer] of [...c.timers]) {
        if (timer.kind === "timeout" && timer.delay === 50) await c.runTimer(id);
      }
    }
    // Watcher deadlines settle abandoned public promises before globals are restored.
    for (const [id, timer] of [...c.timers]) {
      if (timer.kind === "timeout" && timer.delay === runtime?.JOB_STREAM_TIMEOUT_MS) await c.runTimer(id);
    }
    runtime?.disconnect();
    for (let turns = 0; c.pending.size && turns < 100; turns++) await Promise.resolve();
    assert.equal(c.pending.size, 0, "all tracked work must settle before restoring globals");
    assert.ok(streams.sources.every((source) => source.readyState === 2), "all streams closed");
    for (const source of streams.sources) {
      c.ledger.disposedListeners += [...source.listeners.values()].reduce((n, listeners) => n + listeners.size, 0);
      source.listeners.clear(); source.onopen = null; source.onerror = null;
    }
    c.ledger.canceledTimers = c.timers.size;
    c.timers.clear();
    assert.deepEqual(c.ledger.violations, [], "unexpected operations survive product catches");
  } finally {
    console.log(JSON.stringify({ fixture: "wp07-ui", requests: c.requests.map(({ method, url }) => ({ method, url })),
      ...c.ledger, pending: c.pending.size, listeners: streams.sources.reduce((n, s) => n + s.listeners.size, 0) }));
  }
}

/** `buildEnv` adds `VITE_*` build flags to the product build's `import.meta.env`, e.g. to switch a screen off. */
export async function withJobTrackingUi<T>(run: (fixture: JobTrackingUiFixture) => Promise<T>, buildEnv: Readonly<Record<string, string>> = {}): Promise<T> {
  const c = createControls(), streams = streamControls(c);
  const restore = installGlobals(c, streams);
  let runtime: JobTrackingUiRuntime | undefined;
  try {
    runtime = await loadJobTrackingUiRuntime(buildEnv);
    const store = runtime.useAppStore;
    c.setNodePrompt((id) => store.getState().graphNodes.find((node) => node.id === id)?.data.prompt);
    const route: JobTrackingUiFixture["route"] = (method, pathname, handler) => { c.routes.set(`${method.toUpperCase()} ${pathname}`, handler); };
    const engineSnapshot: JobTrackingUiFixture["engineSnapshot"] = async (request, mpw = []) => {
      const { references, ...rest } = request.node ?? {};
      const digests = await Promise.all(((references ?? []) as string[]).map(async (ref) => {
        const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(ref));
        return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
      }));
      return { request: Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)), referenceDigests: digests, mpw: structuredClone(mpw) };
    };
    const engineRunView: JobTrackingUiFixture["engineRunView"] = async (request, options = {}) => {
      const body = request.body as RunSubmissionBody, target = body.targets[0]!, state = options.state ?? "succeeded";
      const snapshot = await engineSnapshot(request, options.mpw);
      return { schema: "imggen2.run/1", runId: "run_fixture", requestId: body.requestId, state, steps: [
        ...(options.promptSteps ?? []),
        { stepId: `stp_${target}`, ordinal: (options.promptSteps ?? []).length, nodeId: target, nodeType: "image.generate", requestId: body.requestId, state,
          clientSnapshot: snapshot, resultText: null, attempts: [], reuse: { policy: body.upstreamReuse ?? "if-same-input", candidate: null, applied: false } },
      ] };
    };
    return await run({ ...c, ...streams, runtime, route, engineSnapshot, engineRunView,
      serveEngineRuns(options) {
        route("GET", "/api/runs", async (get) => {
          const wanted = new URL(get.url).searchParams.get("requestId");
          const posted = c.requests.find((entry) => entry.method === "POST" && new URL(entry.url).pathname === "/api/runs"
            && (entry.body as RunSubmissionBody).requestId === wanted);
          return Response.json({ runs: wanted && posted ? [await engineRunView(posted, options)] : [] });
        });
      } });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  } finally {
    try { await teardown(c, streams, runtime); } finally { restore(); }
  }
}
