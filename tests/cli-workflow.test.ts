import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executionChildEnv } from "./_executionTestProcess.ts";

/**
 * `heituz workflow` against a fake app server: plan opens the template as a new session and asks only for a dry run;
 * run sends exactly the confirmed plan; refusals keep their code; status lists the stored files. Nothing reaches a provider.
 */
type RequestRecord = {
  method: string;
  url: string;
  ifMatch?: string;
  body: Record<string, unknown> | null;
  /** Raw body bytes when the request was not application/json (image imports). */
  raw?: Buffer;
  headers: IncomingHttpHeaders;
};
type Reply = { status?: number; body?: unknown; bytes?: Buffer };

const TEMPLATE_GRAPH = {
  nodes: [
    { id: "n_text", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "saved prompt" } },
    { id: "n_mpw", type: "mpwNode", position: { x: 1, y: 0 }, data: { mpwEnabled: true, mpwEngine: "codex" } },
    { id: "n_image", type: "imageNode", position: { x: 2, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 8 } },
  ],
  edges: [
    { id: "e_1", source: "n_text", target: "n_mpw", sourceHandle: "output", targetHandle: "input" },
    { id: "e_2", source: "n_mpw", target: "n_image", sourceHandle: "output", targetHandle: "input" },
  ],
};
const lane = (provider: string) => ({ provider, model: "m", billing: "subscription" });
const PLAN = { requestId: "", planHash: "hash-1", summary: { run: 2 }, steps: [
  { stepId: "s1", nodeId: "n_mpw", nodeType: "mpw.enhance", disposition: "run", lane: lane("mpw:codex"), estimate: null },
  { stepId: "s2", nodeId: "n_image", nodeType: "image.generate", disposition: "run", lane: lane("grok"), estimate: null },
] };

async function record(req: IncomingMessage): Promise<RequestRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const bodyBuf = Buffer.concat(chunks);
  const isJson = String(req.headers["content-type"] ?? "").startsWith("application/json");
  return {
    method: req.method ?? "GET",
    url: req.url ?? "/",
    ifMatch: req.headers["if-match"] as string | undefined,
    headers: req.headers,
    ...(isJson
      ? { body: bodyBuf.length > 0 ? JSON.parse(bodyBuf.toString("utf8")) : null }
      : { body: null, raw: bodyBuf }),
  };
}

async function fixture(route: (request: RequestRecord) => Reply | undefined) {
  const root = await mkdtemp(join(tmpdir(), "imggen2-cli-workflow-"));
  const requests: RequestRecord[] = [];
  const server = createServer((req, res: ServerResponse) => {
    void record(req).then((request) => {
      requests.push(request);
      const reply = request.url === "/api/health" ? { body: { ok: true, app: "imggen2" } } : route(request) ?? { status: 404, body: { error: { code: "NOT_FOUND", message: "no route" } } };
      if (reply.bytes) { res.writeHead(reply.status ?? 200, { "Content-Type": "application/octet-stream" }); res.end(reply.bytes); return; }
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    }).catch(() => { res.writeHead(500); res.end("fixture failed"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const generated = join(root, "generated");
  const exec = async (command: string, args: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", "bin/imggen2.ts", command, ...args, "--server", base], {
      env: { ...executionChildEnv(), NO_COLOR: "1", IMGGEN2_CONFIG_DIR: join(root, "config"), IMGGEN2_GENERATED_DIR: generated },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    try {
      const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
      return { code, stdout, stderr, out: stdout.trim().startsWith("{") ? JSON.parse(stdout.trim().split("\n").at(-1)!) as Record<string, unknown> : null };
    } finally { clearTimeout(timer); }
  };
  return { requests, generated, root, cli: (...args: string[]) => exec("workflow", args), runCli: (...args: string[]) => exec("run", args), async close() {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } };
}

function templateRoutes(accounts: unknown[], graph: unknown = TEMPLATE_GRAPH, plan?: (req: RequestRecord) => Reply) {
  return (req: RequestRecord): Reply | undefined => {
    if (req.method === "DELETE" && req.url === "/api/sessions/s_new") return { body: { ok: true } };
    if (req.method === "GET" && req.url === "/api/node-templates") return { body: { templates: [{ id: "template_8", name: "Grok 8", description: "", source: "user" }] } };
    if (req.method === "POST" && req.url === "/api/node-templates/template_8/instantiate") return { body: { graph } };
    if (req.method === "POST" && req.url === "/api/sessions") return { status: 201, body: { session: { id: "s_new", graphVersion: 0 } } };
    if (req.method === "PUT" && req.url === "/api/sessions/s_new/graph") return { body: { ok: true, graphVersion: 1 } };
    if (req.method === "POST" && req.url === "/api/runs" && plan) return plan(req);
    if (req.method === "POST" && req.url === "/api/runs") return { body: { ...PLAN, requestId: req.body?.requestId, dryRun: true, accounts } };
    return undefined;
  };
}

test("plan opens the workflow as a new session with the new prompt and asks only for a dry run; an offline account is reported", async (t) => {
  const f = await fixture(templateRoutes([{ account: "chatgpt", ready: true }, { account: "grok", ready: false, reason: "login_required" }]));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--prompt", "a quiet harbour", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const put = f.requests.find((req) => req.method === "PUT")!;
  assert.equal(put.ifMatch, "\"0\"");
  const nodes = put.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>;
  assert.equal(nodes.find((node) => node.id === "n_text")!.data.prompt, "a quiet harbour");
  assert.equal(nodes.find((node) => node.id === "n_mpw")!.data.nodeType, "mpw");
  const runs = f.requests.filter((req) => req.url === "/api/runs");
  assert.equal(runs.length, 1);
  const { requestId, ...dry } = runs[0]!.body!;
  assert.match(String(requestId), /^wf_[a-z0-9]+_[0-9a-f]{8}$/);
  assert.deepEqual(dry, { sessionId: "s_new", graphVersion: 1, targets: ["n_image"], mode: "upstream", dryRun: true });
  assert.equal(result.out!.sessionId, "s_new");
  assert.equal(result.out!.graphVersion, 1);
  assert.deepEqual(result.out!.targets, ["n_image"]);
  assert.equal(result.out!.requestId, requestId);
  assert.equal(result.out!.planHash, "hash-1");
  assert.equal(result.out!.accountsReady, false);
  assert.deepEqual((result.out!.steps as Array<{ lane: { provider: string } }>).map((step) => step.lane.provider), ["mpw:codex", "grok"]);
});

/** The saved template as the studio writes it with a Grok Video node beside the image node that feeds its first socket. */
const VIDEO_TEMPLATE_GRAPH = {
  nodes: [
    { id: "n_image", type: "imageNode", position: { x: 0, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 2 } },
    { id: "n_video", type: "videoNode", position: { x: 240, y: 0 }, data: { nodeType: "video-generate", videoDuration: 9, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3 } },
  ],
  edges: [{ id: "e_vid", source: "n_image", target: "n_video", sourceHandle: "image-out", targetHandle: "img1" }],
};

test("plan runs the image node only, lists the video node for workflow video, and saves it as the canvas's own node", async (t) => {
  const f = await fixture(templateRoutes([], VIDEO_TEMPLATE_GRAPH));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.deepEqual(result.out!.targets, ["n_image"]);
  assert.deepEqual((result.out!.videoNodes as Array<{ node: string }>).map((video) => video.node), ["n_video"]);
  assert.deepEqual((result.out!.steps as Array<{ nodeId: string }>).map((step) => step.nodeId), ["n_mpw", "n_image"]);
  const graph = f.requests.find((req) => req.method === "PUT")!.body as { nodes: Array<{ id: string; data: Record<string, unknown> }>; edges: Array<{ id: string; data: Record<string, unknown> }> };
  assert.deepEqual(graph.nodes.find((node) => node.id === "n_video")!.data, { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null,
    nodeType: "video-generate", videoDuration: 9, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3,
    status: "empty", pendingRequestId: null, pendingPhase: null, clientId: "n_video" });
  assert.deepEqual(graph.edges.find((edge) => edge.id === "e_vid")!.data, { sourceHandle: "image-out", targetHandle: "img1" });
  assert.deepEqual(f.requests.filter((req) => req.url === "/api/runs")[0]!.body!.targets, ["n_image"]);
});

/** A plain Grok image node with no saved options, the shape the Threads template's generator has. */
const QUALITY_GRAPH = {
  nodes: [
    { id: "n_text", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", prompt: "saved prompt" } },
    { id: "n_image", type: "imageNode", position: { x: 240, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", size: "1024x1024", n: 2 } },
  ],
  edges: [{ id: "e1", source: "n_text", target: "n_image", sourceHandle: "output", targetHandle: "input" }],
};

test("plan --edits saves a generator's quality in its options and lists the edit; nothing else of the node changes", async (t) => {
  const routes = templateRoutes([], QUALITY_GRAPH);
  const f = await fixture((req) => req.method === "GET" && req.url === "/api/node-templates/template_8/export" ? { body: { graph: QUALITY_GRAPH } } : routes(req));
  t.after(() => f.close());
  const edits = JSON.stringify([{ node: "kind:generator", set: { size: "grok:3:4:2k", quality: "medium" } }]);
  const result = await f.cli("plan", "template_8", "--edits", edits, "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const put = f.requests.find((req) => req.method === "PUT")!;
  const data = (put.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>).find((node) => node.id === "n_image")!.data;
  assert.deepEqual([data.provider, data.model, data.size, data.n], ["grok", "grok-imagine-image-2.0", "grok:3:4:2k", 2]);
  assert.deepEqual(data.workflowDraft, { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { quality: "medium" } });
  assert.deepEqual((result.out!.edits as Array<{ node: string; set: unknown }>).map(({ node, set }) => [node, set]), [["n_image", { size: "grok:3:4:2k", quality: "medium" }]]);
  assert.deepEqual(f.requests.filter((req) => req.url === "/api/runs")[0]!.body!.targets, ["n_image"]);
  // The plan answer carries the generator's saved request options, so a caller need not read the session back over HTTP.
  assert.deepEqual(result.out!.requestOptions, { n_image: { quality: "medium" } });
});

test("run sends exactly the confirmed plan, and a refusal keeps its code and details", async (t) => {
  let refuse = false;
  const f = await fixture((req) => {
    if (req.method === "GET" && req.url === "/api/runs?requestId=wf_x_1&limit=1") return { body: { runs: [] } };
    if (req.url !== "/api/runs") return undefined;
    if (req.body?.dryRun === true) return { body: { ...PLAN, requestId: req.body?.requestId, dryRun: true, accounts: [] } };
    if (refuse) return { status: 422, body: { error: { code: "ACCOUNT_OFFLINE", message: "An account used by this run requires login",
      details: { accounts: [{ account: "grok", ready: false, reason: "login_required" }] } } } };
    return { status: 202, body: { ...PLAN, requestId: req.body?.requestId, runId: "run_1", state: "running" } };
  });
  t.after(() => f.close());
  const args = ["run", "--session", "s_new", "--graph-version", "1", "--target", "n_image", "--request-id", "wf_x_1", "--plan-hash", "hash-1", "--json"];
  const started = await f.cli(...args);
  assert.equal(started.code, 0, started.stderr);
  assert.deepEqual(f.requests.at(-1)!.body, { sessionId: "s_new", graphVersion: 1, targets: ["n_image"], mode: "upstream", requestId: "wf_x_1", expectedPlanHash: "hash-1" });
  assert.deepEqual(started.out, { ok: true, requestId: "wf_x_1", runId: "run_1", state: "running", deduplicated: false, reused: false });
  refuse = true;
  const offline = await f.cli(...args);
  assert.equal(offline.code, 5);
  assert.equal(offline.out!.ok, false);
  assert.equal(offline.out!.code, "ACCOUNT_OFFLINE");
  assert.deepEqual(offline.out!.details, { accounts: [{ account: "grok", ready: false, reason: "login_required" }] });
});

test("run of a plan with credit steps needs a spend cap the plan fits under, sends it, and leaves a run already started alone", async (t) => {
  const credit = { ...PLAN, summary: { run: 2, estimate: { byUnit: { credits: 8, text: 1 }, spend: 8, unavailableSteps: 0 } }, steps: [
    PLAN.steps[0]!, { ...PLAN.steps[1]!, lane: { provider: "fal", model: "fal-ai/nano-banana-2", billing: "credits" } },
  ] };
  let started = false;
  const f = await fixture((req) => {
    if (req.method === "GET" && req.url === "/api/runs?requestId=wf_c_1&limit=1") return { body: { runs: started ? [{ runId: "run_c" }] : [] } };
    if (req.url !== "/api/runs" || req.method !== "POST") return undefined;
    if (req.body?.dryRun === true) return { body: { ...credit, requestId: req.body?.requestId, dryRun: true, accounts: [] } };
    started = true;
    return { status: 202, body: { requestId: req.body?.requestId, runId: "run_c", state: "running" } };
  });
  t.after(() => f.close());
  const args = ["run", "--session", "s_new", "--graph-version", "1", "--target", "n_image", "--request-id", "wf_c_1", "--plan-hash", "hash-1", "--json"];
  const submitted = () => f.requests.filter((req) => req.method === "POST" && req.url === "/api/runs" && req.body?.dryRun !== true);
  const missing = await f.cli(...args);
  assert.equal(missing.code, 5);
  assert.equal(missing.out!.code, "CREDIT_SPEND_CAP_REQUIRED");
  assert.deepEqual([missing.out!.creditSteps, missing.out!.spend], [1, 8]);
  const dry = f.requests.find((req) => req.body?.dryRun === true)!;
  assert.equal("expectedPlanHash" in dry.body!, false, "the pricing dry run never answers for the confirmed hash");
  const low = await f.cli(...args, "--spend-cap", "7");
  assert.equal(low.out!.code, "SPEND_CAP_BELOW_PLAN");
  const bad = await f.cli(...args, "--spend-cap", "-1");
  assert.equal(bad.out!.code, "SPEND_CAP_INVALID");
  assert.equal(submitted().length, 0, "nothing was sent while the cap was missing or too low");
  const ok = await f.cli(...args, "--spend-cap", "10");
  assert.equal(ok.code, 0, ok.stderr + ok.stdout);
  assert.deepEqual(submitted().map((req) => req.body), [{ sessionId: "s_new", graphVersion: 1, targets: ["n_image"], mode: "upstream", requestId: "wf_c_1", expectedPlanHash: "hash-1", spendCap: 10 }]);
  const dryRuns = f.requests.filter((req) => req.body?.dryRun === true).length;
  const again = await f.cli(...args);
  assert.equal(again.code, 0, "a request already in the ledger is answered from its run, cap or not");
  assert.equal(f.requests.filter((req) => req.body?.dryRun === true).length, dryRuns, "and is not priced again");
});

test("plan says when a cap is needed: credit steps, and the spend the cap is compared with", async (t) => {
  const f = await fixture(templateRoutes([], TEMPLATE_GRAPH, (req) => ({ body: { ...PLAN, requestId: req.body?.requestId, dryRun: true, accounts: [],
    summary: { run: 2, estimate: { spend: 12 } }, steps: [PLAN.steps[0]!, { ...PLAN.steps[1]!, lane: { provider: "fal", model: "m", billing: "credits" } }] } })));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.deepEqual([result.out!.creditSteps, result.out!.spendCapRequired, result.out!.spend], [1, true, 12]);
});

/** A directory the CLI process never sees: the server's own folder, which is not the one the CLI's environment names. */
const SERVER_GENERATED = "/srv/imggen2-server/generated";

function statusFixtureRoutes(read: () => { state: string; path: boolean }) {
  const result = (filename: string, path: boolean) => ({ nodeId: "n_image", filename, sha256: "s", bytes: 1, ...(path ? { path: `${SERVER_GENERATED}/${filename}` } : {}) });
  const attempt = (state: string, results: unknown[]) => ({ attemptId: `att_${state}`, state, stage: null, reasonCode: null, reason: null, result: results[0] ?? null, results });
  return (req: RequestRecord): Reply | undefined => {
    if (req.url !== "/api/runs/wf_x_1") return undefined;
    const { state, path } = read();
    return { body: { requestId: "wf_x_1", runId: "run_1", state, steps: [
      { stepId: "s1", nodeId: "n_mpw", nodeType: "mpw.enhance", state: "succeeded", reasonCode: null, reason: null, attempts: [attempt("succeeded", [])] },
      { stepId: "s2", nodeId: "n_image", nodeType: "image.generate", state, reasonCode: null, reason: null,
        attempts: [attempt(state === "succeeded" ? "succeeded" : "failed", state === "succeeded" ? [result("a.png", path), result("b.png", path)] : [])] },
    ] } };
  };
}

test("status lists every stored image of the run with the path the server reports; a failed run exits 1", async (t) => {
  let state = "succeeded";
  const f = await fixture(statusFixtureRoutes(() => ({ state, path: true })));
  t.after(() => f.close());
  const done = await f.cli("status", "wf_x_1", "--json");
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.out!.outcome, "succeeded");
  assert.notEqual(f.generated, SERVER_GENERATED);
  assert.deepEqual(done.out!.files, [
    { filename: "a.png", path: `${SERVER_GENERATED}/a.png`, url: "/generated/a.png" },
    { filename: "b.png", path: `${SERVER_GENERATED}/b.png`, url: "/generated/b.png" },
  ]);
  state = "failed";
  const failed = await f.cli("status", "wf_x_1", "--json");
  assert.equal(failed.code, 1);
  assert.equal(failed.out!.outcome, "failed");
  assert.deepEqual(failed.out!.files, []);
});

test("status never builds a path from the CLI's own folder: a server that reports none gets the URL only", async (t) => {
  const f = await fixture(statusFixtureRoutes(() => ({ state: "succeeded", path: false })));
  t.after(() => f.close());
  const json = await f.cli("status", "wf_x_1", "--json");
  assert.equal(json.code, 0, json.stderr + json.stdout);
  assert.deepEqual(json.out!.files, [
    { filename: "a.png", path: null, url: "/generated/a.png" },
    { filename: "b.png", path: null, url: "/generated/b.png" },
  ]);
  assert.equal(json.stdout.includes(f.generated), false);
  const text = await f.cli("status", "wf_x_1");
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stdout.includes(f.generated), false);
  assert.match(text.stdout, /\/generated\/a\.png/);
});

/** The older seed form (lib/nodeTemplateSeeds.ts): `data.kind` names the node, and each generation node carries its own prompt. */
const oldNode = (id: string, kind: string, x: number, prompt = "") => ({ id, type: "imageNode", position: { x, y: 0 }, data: { kind, status: "idle", prompt } });
const oldEdge = (id: string, source: string, target: string) => ({ id, source, target, sourceHandle: "output", targetHandle: "input" });
const EDIT_I2V_GRAPH = {
  nodes: [oldNode("reference", "reference", 0), oldNode("edit", "edit", 1, "edit prompt"), oldNode("video", "video", 2)],
  edges: [oldEdge("reference-edit", "reference", "edit"), oldEdge("edit-video", "edit", "video")],
};

test("plan --prompt sets the target node's own prompt in an older template with no prompt node", async (t) => {
  const f = await fixture(templateRoutes([], EDIT_I2V_GRAPH));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--prompt", "a slow pan", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const nodes = f.requests.find((req) => req.method === "PUT")!.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>;
  assert.deepEqual(nodes.map((node) => [node.id, node.data.prompt]), [["reference", ""], ["edit", "edit prompt"], ["video", "a slow pan"]]);
  assert.deepEqual(result.out!.targets, ["video"]);
});

test("plan --prompt with several prompt nodes feeding the target names them and creates no session", async (t) => {
  const graph = {
    nodes: [oldNode("p1", "prompt", 0, "one"), oldNode("p2", "prompt", 0, "two"), oldNode("gen", "generator", 1)],
    edges: [oldEdge("e1", "p1", "gen"), oldEdge("e2", "p2", "gen")],
  };
  const f = await fixture(templateRoutes([], graph));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--prompt", "x", "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "WORKFLOW_PROMPT_UNCLEAR");
  assert.deepEqual(result.out!.candidates, ["p1", "p2"]);
  assert.equal(f.requests.some((req) => req.url === "/api/sessions"), false);
});

test("plan targets every final image node: two images a video node reads share their prompt, and run sends both", async (t) => {
  const graph = {
    nodes: [oldNode("p", "prompt", 0, "a harbour"), oldNode("a", "generator", 1), oldNode("b", "generator", 1),
      { id: "v", type: "videoNode", position: { x: 2, y: 0 }, data: { nodeType: "video-generate", prompt: "" } }],
    edges: [oldEdge("pa", "p", "a"), oldEdge("pb", "p", "b"),
      { id: "av", source: "a", target: "v", sourceHandle: "image-out", targetHandle: "img1" }, { id: "bv", source: "b", target: "v", sourceHandle: "image-out", targetHandle: "img2" }],
  };
  const routes = templateRoutes([], graph);
  const f = await fixture((req) => (req.method === "GET" && req.url === "/api/runs?requestId=wf_m_1&limit=1" ? { body: { runs: [] } } : routes(req)));
  t.after(() => f.close());
  const planned = await f.cli("plan", "template_8", "--prompt", "a harbour at dusk", "--json");
  assert.equal(planned.code, 0, planned.stderr + planned.stdout);
  assert.deepEqual(planned.out!.targets, ["a", "b"]);
  assert.deepEqual(f.requests.find((req) => req.url === "/api/runs")!.body!.targets, ["a", "b"]);
  const nodes = f.requests.find((req) => req.method === "PUT")!.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>;
  assert.equal(nodes.find((node) => node.id === "p")!.data.prompt, "a harbour at dusk", "the one prompt node feeding both targets");

  const own = await fixture(templateRoutes([], { ...graph, edges: graph.edges.filter((edge) => edge.source !== "p") }));
  t.after(() => own.close());
  const unclear = await own.cli("plan", "template_8", "--prompt", "x", "--json");
  assert.equal(unclear.code, 5);
  assert.equal(unclear.out!.code, "WORKFLOW_PROMPT_UNCLEAR");
  assert.deepEqual(unclear.out!.candidates, ["a", "b"]);

  const run = await f.cli("run", "--session", "s_new", "--graph-version", "1", "--target", "a, b", "--request-id", "wf_m_1", "--plan-hash", "hash-1", "--json");
  assert.equal(run.code, 0, run.stderr + run.stdout);
  assert.deepEqual(f.requests.filter((req) => req.url === "/api/runs" && req.method === "POST").at(-1)!.body!.targets, ["a", "b"]);
});

test("a text-to-video workflow plans with no dry run: the session is saved with the prompt and the video nodes are listed", async (t) => {
  const graph = {
    nodes: [{ id: "p", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "saved" } },
      { id: "v", type: "videoNode", position: { x: 1, y: 0 }, data: { nodeType: "video-generate", prompt: "", videoDuration: 6 } }],
    edges: [{ id: "pv", source: "p", target: "v", sourceHandle: "prompt-out", targetHandle: "prompt-in" }],
  };
  const f = await fixture(templateRoutes([], graph));
  t.after(() => f.close());
  const planned = await f.cli("plan", "template_8", "--prompt", "waves at night", "--json");
  assert.equal(planned.code, 0, planned.stderr + planned.stdout);
  assert.equal(planned.out!.videoOnly, true);
  assert.deepEqual(planned.out!.targets, []);
  assert.deepEqual(planned.out!.steps, []);
  assert.equal(planned.out!.requestId, null);
  assert.deepEqual((planned.out!.videoNodes as Array<{ node: string; promptFrom: string }>).map((node) => [node.node, node.promptFrom]), [["v", "text"]]);
  assert.equal(f.requests.some((req) => req.url === "/api/runs"), false, "nothing to dry-run");
  const nodes = f.requests.find((req) => req.method === "PUT")!.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>;
  assert.equal(nodes.find((node) => node.id === "p")!.data.prompt, "waves at night");

  const listed = await f.cli("list", "--json");
  const flow = (listed.out!.workflows as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual([flow.runnable, flow.videoOnly, flow.targets], [true, true, []]);

  const viaMpw = await fixture(templateRoutes([], {
    nodes: [...graph.nodes, { id: "m", type: "mpwNode", position: { x: 0, y: 1 }, data: { mpwEnabled: true } }],
    edges: [{ id: "pm", source: "p", target: "m", sourceHandle: "output", targetHandle: "input" },
      { id: "mv", source: "m", target: "v", sourceHandle: "prompt-out", targetHandle: "prompt-in" }],
  }));
  t.after(() => viaMpw.close());
  const refused = await viaMpw.cli("plan", "template_8", "--json");
  assert.equal(refused.code, 5);
  assert.equal(refused.out!.code, "WORKFLOW_TARGET_UNCLEAR");
  assert.equal(viaMpw.requests.some((req) => req.url === "/api/sessions"), false, "refused before any session");
});

test("a plan the server refuses removes the session it opened; an accepted plan keeps it", async (t) => {
  const refusal = { status: 422, body: { error: { code: "INVALID_PROMPT", message: "Prompt must be a non-empty string" } } };
  const f = await fixture(templateRoutes([], EDIT_I2V_GRAPH, () => refusal));
  t.after(() => f.close());
  const refused = await f.cli("plan", "template_8", "--json");
  assert.equal(refused.code, 5);
  assert.equal(refused.out!.code, "INVALID_PROMPT");
  assert.equal(f.requests.filter((req) => req.method === "DELETE").map((req) => req.url).join(), "/api/sessions/s_new");

  const kept = await fixture(templateRoutes([]));
  t.after(() => kept.close());
  assert.equal((await kept.cli("plan", "template_8", "--json")).code, 0);
  assert.equal(kept.requests.some((req) => req.method === "DELETE"), false);
});

/** A run of the MPW · Grok 8 workflow as the ledger records it: the prompt step's attempt succeeds without an image. */
function ledgerView(state: string, image: { state: string; files: string[] }, mpw: { state: string; reason?: string }, serverPath = false) {
  const result = (filename: string) => ({ nodeId: "n_image", filename, sha256: "s", bytes: 1, ...(serverPath ? { path: `${SERVER_GENERATED}/${filename}` } : {}) });
  const attempt = (attemptState: string, files: string[], reason: string | null = null) =>
    ({ attemptId: `att_${attemptState}`, state: attemptState, stage: null, reasonCode: reason ? "MPW_FAILED" : null, reason, result: files[0] ? result(files[0]) : null, results: files.map(result) });
  return { requestId: "wf_x_1", runId: "run_1", state, steps: [
    { stepId: "s1", nodeId: "n_mpw", nodeType: "mpw.enhance", state: mpw.state, reasonCode: null, reason: null,
      attempts: [attempt(mpw.state, [], mpw.reason ?? null)] },
    { stepId: "s2", nodeId: "n_image", nodeType: "image.generate", state: image.state, reasonCode: mpw.state === "failed" ? "UPSTREAM_FAILED" : null, reason: null,
      attempts: image.state === "skipped" ? [] : [attempt(image.state, image.files)] },
  ] };
}

test("run status reads the image step, so an MPW step before it does not turn a finished run into a failed one", async (t) => {
  const eight = Array.from({ length: 8 }, (_, index) => `g${index}.png`);
  let view: unknown = ledgerView("succeeded", { state: "succeeded", files: eight }, { state: "succeeded" });
  const f = await fixture((req) => req.url === "/api/runs/wf_x_1" ? { body: view } : undefined);
  t.after(() => f.close());
  const done = await f.runCli("status", "wf_x_1", "--json");
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.out!.outcome, "succeeded");
  assert.equal(done.out!.ok, true);
  assert.equal(done.out!.path, undefined, "a server that reports no path gets none made up from the CLI's folder");
  assert.equal(done.out!.url, "/generated/g0.png");
  view = ledgerView("succeeded", { state: "succeeded", files: eight }, { state: "succeeded" }, true);
  const located = await f.runCli("status", "wf_x_1", "--json");
  assert.equal(located.out!.path, `${SERVER_GENERATED}/g0.png`);
  assert.equal(located.out!.url, "/generated/g0.png");

  view = ledgerView("failed", { state: "failed", files: [] }, { state: "succeeded" });
  const failed = await f.runCli("status", "wf_x_1", "--json");
  assert.equal(failed.code, 1);
  assert.equal(failed.out!.outcome, "failed");

  view = ledgerView("failed", { state: "skipped", files: [] }, { state: "failed", reason: "engine offline" });
  const mpwFailed = await f.runCli("status", "wf_x_1", "--json");
  assert.equal(mpwFailed.code, 1);
  assert.equal(mpwFailed.out!.outcome, "failed");
});

// ---------------------------------------------------------------------------
// Node edits + photo attach (S2): the fake app's own routes, the Threads
// workflow (text → Grok generator → save, one image-load node), and the tests
// of `plan --edits` end to end against it.
// ---------------------------------------------------------------------------

const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const sha256hex = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
/** A small fake photo: real PNG magic + a tag. */
const fakePhoto = (tag: string): Buffer => Buffer.concat([PNG_MAGIC, Buffer.from(tag.padEnd(16, "."))]);
/** The app's stored copy of an imported photo: original bytes + the metadata the app embeds. */
const storedCopy = (bytes: Buffer): Buffer => Buffer.concat([bytes, Buffer.from("META")]);

type EditJson = Record<string, unknown>;

/** The per-step refs inputs the plan carries for one attached image-load node. */
function refInputsFor(stored: Array<{ sha256: string }>): Array<{ port: string; index: number; type: string; fromNode: string; fromPort: string; sha256: string }> {
  return stored.map(({ sha256 }, index) => ({ port: "refs", index, type: "image", fromNode: "i_ref", fromPort: "image", sha256 }));
}

/** The dry-run plan the fake app answers for the Threads workflow: 8 image.generate steps on i_image. */
function threadsPlan(stepRefInputs: (stepIndex: number) => Array<{ sha256: string }>, totalSteps = 8) {
  return {
    planHash: "hash-1", summary: { run: totalSteps }, accounts: [{ account: "grok", ready: true }],
    steps: Array.from({ length: totalSteps }, (_, index) => {
      const refInputs = refInputsFor(stepRefInputs(index));
      return { stepId: `g${index + 1}`, nodeId: "i_image", nodeType: "image.generate", disposition: "run",
        lane: { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" }, estimate: null,
        inputs: [{ port: "prompt", index: 0, type: "text", fromNode: null, fromPort: null, sha256: "p" }, ...refInputs] };
    }),
  };
}


interface ThreadsReply extends Reply { bytes?: Buffer }
type ThreadsRoute = (request: RequestRecord) => ThreadsReply | undefined;

/**
 * The fake app behind `workflow plan --edits` on the Threads template. Options say what the app refuses (import 400,
 * element 400) and which dry-run plan it answers; everything else keeps the standard templateRoutes shape.
 */
function threadsRoutes(opts: {
  graph?: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  exportGraph?: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  /** The dry-run plan the app answers; by default every step lists the stored copy of every photo imported so far. */
  plan?: () => unknown;
  importStatus?: number;
  importError?: { error: string; code: string };
  elementStatus?: number;
  elementError?: { error: string; code: string };
  /** The nth import (1-based) the app refuses; earlier ones are accepted. */
  importFailsOn?: number;
  /** The dry run the app refuses outright. */
  runRefusal?: { status: number; body: unknown };
  /** What the app answers to the delete of an element and of a library file (default: ok). */
  deleteAssetStatus?: number;
  deleteFileStatus?: number;
} = {}): ThreadsRoute {
  const graph = opts.graph ?? THREADS_GRAPH;
  const exported = opts.exportGraph ?? EXPORTED_THREADS;
  const importCount = { n: 0 }, elementCount = { n: 0 };
  const imported = new Map<string, Buffer>();
  const planBody = () => opts.plan?.() ?? threadsPlan(() => [...imported.values()].map((bytes) => ({ sha256: sha256hex(storedCopy(bytes)) })));
  return (req) => {
    if (req.method === "POST" && req.url === "/api/history/import-local") {
      importCount.n += 1;
      if (opts.importStatus || opts.importFailsOn === importCount.n) return { status: opts.importStatus ?? 400, body: opts.importError ?? { error: { code: "IMPORT_FAILED", message: "import refused" } } };
      const filename = `imported-${importCount.n}.png`;
      imported.set(filename, req.raw ?? Buffer.alloc(0));
      return { status: 201, body: { item: { filename, url: `/generated/${filename}`, image: `/generated/${filename}` } } };
    }
    if (req.method === "GET" && req.url!.startsWith("/generated/imported-")) {
      return { bytes: storedCopy(imported.get(decodeURIComponent(req.url!.slice("/generated/".length))) ?? Buffer.alloc(0)) };
    }
    if (req.method === "POST" && req.url === "/api/assets") {
      elementCount.n += 1;
      if (opts.elementStatus) return { status: opts.elementStatus, body: opts.elementError };
      return { status: 201, body: { asset: { id: `a_${elementCount.n}` } } };
    }
    if (req.method === "GET" && req.url === "/api/node-templates") {
      return { body: { templates: [{ id: "template_threads", name: "Threads", description: "", source: "user" }] } };
    }
    if (req.method === "POST" && req.url === "/api/node-templates/template_threads/instantiate") return { body: { graph } };
    if (req.method === "GET" && req.url === "/api/node-templates/template_threads/export") return { body: { kind: "imggen2.node-template", version: 1, graph: exported } };
    if (req.method === "DELETE" && req.url === "/api/sessions/s_new") return { body: { ok: true } };
    if (req.method === "DELETE" && req.url!.startsWith("/api/assets/")) {
      return opts.deleteAssetStatus ? { status: opts.deleteAssetStatus, body: { error: { code: "DELETE_FAILED", message: "the app would not delete it" } } } : { body: { ok: true } };
    }
    if (req.method === "DELETE" && /^\/api\/history\/[^/]+\/permanent$/.test(req.url!)) {
      return opts.deleteFileStatus ? { status: opts.deleteFileStatus, body: { error: "the app would not delete it", code: "DELETE_FAILED" } } : { body: { ok: true } };
    }
    if (req.method === "POST" && req.url === "/api/sessions") return { status: 201, body: { session: { id: "s_new", graphVersion: 0 } } };
    if (req.method === "PUT" && req.url === "/api/sessions/s_new/graph") return { body: { ok: true, graphVersion: 1 } };
    if (req.method === "POST" && req.url === "/api/runs" && opts.runRefusal) return opts.runRefusal;
    if (req.method === "POST" && req.url === "/api/runs") return { body: { ...(planBody() as object), requestId: req.body?.requestId, dryRun: true } };
    return undefined;
  };
}

/** The DELETE requests of a fixture, in order, as `METHOD url`-less urls. */
const deletesOf = (f: { requests: RequestRecord[] }): string[] => f.requests.filter((req) => req.method === "DELETE").map((req) => req.url);

/** The put graph of a threads run, its nodes keyed by id. */
function putNodesOf(f: { requests: RequestRecord[] }): Map<string, Record<string, unknown>> {
  const put = f.requests.find((req) => req.method === "PUT")!;
  const nodes = put.body!.nodes as Array<{ id: string; data: Record<string, unknown> }>;
  return new Map(nodes.map((node) => [node.id, node.data]));
}

const THREADS_GRAPH = {
  nodes: [
    { id: "i_text", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "saved prompt" } },
    { id: "i_ref", type: "referenceNode", position: { x: 1, y: 0 }, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "i_image", type: "imageNode", position: { x: 2, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", size: "1024x1024", n: 8, inputCount: 2 } },
    { id: "i_save", type: "imageSaveNode", position: { x: 3, y: 0 }, data: { nodeType: "image-save" } },
  ],
  edges: [
    { id: "e1", source: "i_text", target: "i_image", sourceHandle: "output", targetHandle: "input" },
    { id: "e2", source: "i_ref", target: "i_image", sourceHandle: "refs", targetHandle: "img1" },
    { id: "e3", source: "i_image", target: "i_save", sourceHandle: "images-out", targetHandle: "images-in" },
  ],
};

/** The same nodes in save order with the template's own ids (only id/edge ids change). */
const EXPORTED_THREADS = {
  nodes: THREADS_GRAPH.nodes.map((node, index) => ({ ...node, id: `template-node-${index + 1}` })),
  edges: [
    { id: "te1", source: "template-node-1", target: "template-node-3", sourceHandle: "output", targetHandle: "input" },
    { id: "te2", source: "template-node-2", target: "template-node-3", sourceHandle: "refs", targetHandle: "img1" },
    { id: "te3", source: "template-node-3", target: "template-node-4", sourceHandle: "images-out", targetHandle: "images-in" },
  ],
};

test("plan --edits imports the photo, builds the element and saves the graph before the dry run; the session stays", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  const photo = fakePhoto("one");
  await writeFile(photoPath, photo);
  const sourceSha = sha256hex(photo);
  const storedSha = sha256hex(storedCopy(photo));
  const edits = JSON.stringify([
    { node: "kind:reference", set: { images: [photoPath] } },
    { node: "kind:generator", set: { size: "grok:3:4:1k", n: 8 } },
  ]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  // The photo goes to the library before anything session-shaped is made.
  const order = f.requests.map((req) => `${req.method} ${req.url}`);
  const indexOf = (needle: string) => order.findIndex((entry) => entry.startsWith(needle));
  assert.ok(indexOf("POST /api/history/import-local") < indexOf("POST /api/sessions"), "import happens before the session is created");
  assert.ok(indexOf("GET /generated/imported-1.png") < indexOf("POST /api/sessions"));
  assert.ok(indexOf("POST /api/assets") < indexOf("POST /api/sessions"));
  assert.ok(indexOf("PUT /api/sessions") < indexOf("POST /api/runs"));
  const imported = f.requests.find((req) => req.method === "POST" && req.url === "/api/history/import-local")!;
  assert.equal(imported.headers["content-type"], "image/png");
  assert.equal(decodeURIComponent(String(imported.headers["x-imggen2-original-filename"])), "photo.png");
  assert.ok(imported.raw!, "the import body is kept raw");
  assert.ok(imported.raw!.equals(photo));
  const assets = f.requests.find((req) => req.method === "POST" && req.url === "/api/assets")!;
  assert.deepEqual(assets.body, {
    kind: "element", name: "photo.png", filePath: "imported-1.png", tags: ["imggen2.workflow-attach"],
    metadata: { elementKind: "scene", name: "photo.png", refs: ["imported-1.png"],
      workflowAttach: { version: 1, committed: false, sources: [sourceSha], stored: [{ filename: "imported-1.png", sha256: storedSha }] } },
  });
  const nodes = putNodesOf(f);
  const refData = nodes.get("i_ref")!;
  assert.deepEqual([refData.nodeType, refData.elementId, refData.elementName, refData.thumbnailUrl, refData.refCount, refData.missing],
    ["element-reference", "a_1", "photo.png", "/generated/imported-1.png", 1, false]);
  const image = nodes.get("i_image")!;
  assert.equal(image.size, "grok:3:4:1k");
  assert.equal(image.n, 8);
  assert.equal(image.provider, "grok");
  assert.equal(image.model, "grok-imagine-image-2.0");
  assert.equal(image.inputCount, 2);
  const textNode = nodes.get("i_text")!;
  assert.equal(textNode.prompt, "p");
  assert.equal(nodes.get("i_save")!.nodeType, "image-save");
  assert.equal(f.requests.some((req) => req.method === "DELETE"), false, "an accepted plan keeps its session");
  const ref = (result.out!.references as Array<Record<string, unknown>>)[0]!;
  assert.equal(ref.node, "template-node-2");
  assert.equal(ref.nodeId, "i_ref");
  assert.equal(ref.elementId, "a_1");
  assert.equal(ref.deliveredSteps, 8);
  assert.equal(ref.feedsSteps, 8);
  const images = ref.images as Array<Record<string, unknown>>;
  assert.equal(images.length, 1);
  assert.equal(images[0]!.path, photoPath);
  assert.equal(images[0]!.sourceSha256, sourceSha);
  assert.equal(images[0]!.storedSha256, storedSha);
  assert.equal(images[0]!.filename, "imported-1.png");
  const editsOut = result.out!.edits as Array<Record<string, unknown>>;
  assert.deepEqual(editsOut.map((edit) => [edit.selector, edit.node, edit.kind]), [
    ["kind:reference", "template-node-2", "reference"],
    ["kind:generator", "template-node-3", "generator"],
  ]);
});

test("plan --edits with several photos makes one element of them all, in order", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const photos = [fakePhoto("one"), fakePhoto("two"), fakePhoto("three")];
  const paths: string[] = [];
  for (const [index, photo] of photos.entries()) {
    const path = join(f.root, `photo${index + 1}.png`);
    await writeFile(path, photo);
    paths.push(path);
  }
  const storedHashes = photos.map((photo) => sha256hex(storedCopy(photo)));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: paths } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const imports = f.requests.filter((req) => req.method === "POST" && req.url === "/api/history/import-local");
  assert.equal(imports.length, 3);
  const assets = f.requests.find((req) => req.method === "POST" && req.url === "/api/assets")!;
  assert.equal(imports.filter((req, i) => decodeURIComponent(String(req.headers["x-imggen2-original-filename"])) === `photo${i + 1}.png`).length, 3);
  const attachBody = assets.body as { kind: string; name: string; filePath: string; tags: string[]; metadata: Record<string, unknown> };
  const { workflowAttach, ...sceneMetadata } = attachBody.metadata;
  assert.deepEqual({ ...attachBody, metadata: sceneMetadata }, {
    kind: "element", name: "photo1.png +2", filePath: "imported-1.png", tags: ["imggen2.workflow-attach"],
    metadata: { elementKind: "scene", name: "photo1.png +2", refs: ["imported-1.png", "imported-2.png", "imported-3.png"] },
  });
  assert.equal((workflowAttach as { sources: string[] }).sources.length, 3);
  const ref = (result.out!.references as Array<Record<string, unknown>>)[0]!;
  const images = ref.images as Array<Record<string, unknown>>;
  assert.equal(images.length, 3);
  assert.deepEqual(images.map((image) => image.filename), ["imported-1.png", "imported-2.png", "imported-3.png"]);
  assert.equal(ref.deliveredSteps, 8);
  assert.equal(ref.feedsSteps, 8);
  assert.deepEqual(images.map((image) => image.storedSha256), storedHashes, "the stored copies' hashes, in order");
});

test("plan --edits accepts template node ids as selectors", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([
    { node: "template-node-2", set: { images: [photoPath] } },
    { node: "template-node-3", set: { n: 4 } },
  ]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const nodes = putNodesOf(f);
  assert.equal(nodes.get("i_ref")!.elementId, "a_1");
  assert.equal(nodes.get("i_image")!.n, 4);
  const editsOut = result.out!.edits as Array<Record<string, unknown>>;
  assert.deepEqual(editsOut.map((edit) => edit.node), ["template-node-2", "template-node-3"]);
});

test("a refusal before submit creates no session, no import, no asset and no PUT", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const absent = join(f.root, "absent.png");
  const relative = "rel/photo.png";
  const textFile = join(f.root, "notimage.txt");
  await writeFile(textFile, "this is not a picture at all");
  const bigFile = join(f.root, "big.png");
  await writeFile(bigFile, Buffer.concat([PNG_MAGIC, Buffer.alloc(5_600_000 - PNG_MAGIC.length)]));
  const cases: Array<{ name: string; edits: EditJson[]; code: string }> = [
    { name: "absent file", edits: [{ node: "kind:reference", set: { images: [absent] } }], code: "WORKFLOW_REFERENCE_NOT_FOUND" },
    { name: "relative path", edits: [{ node: "kind:reference", set: { images: [relative] } }], code: "WORKFLOW_REFERENCE_NOT_FOUND" },
    { name: "unsupported", edits: [{ node: "kind:reference", set: { images: [textFile] } }], code: "WORKFLOW_REFERENCE_UNSUPPORTED" },
    { name: "too large", edits: [{ node: "kind:reference", set: { images: [bigFile] } }], code: "WORKFLOW_REFERENCE_TOO_LARGE" },
    { name: "prompt on generator", edits: [{ node: "kind:generator", set: { prompt: "x" } }], code: "WORKFLOW_EDIT_FIELD_NOT_ALLOWED" },
    { name: "unknown node", edits: [{ node: "nope", set: { n: 2 } }], code: "WORKFLOW_EDIT_NODE_NOT_FOUND" },
    { name: "twice the same node", edits: [{ node: "kind:generator", set: { n: 2 } }, { node: "template-node-3", set: { size: "grok:1:1:1k" } }], code: "WORKFLOW_EDIT_CONFLICT" },
    { name: "prompt twice", edits: [{ node: "kind:text", set: { prompt: "x" } }], code: "WORKFLOW_EDIT_CONFLICT" },
    { name: "quality the model does not take", edits: [{ node: "kind:generator", set: { quality: "xhigh" } }], code: "WORKFLOW_EDIT_INVALID" },
    { name: "not a quality any model takes", edits: [{ node: "kind:generator", set: { quality: "auto" } }], code: "WORKFLOW_EDIT_INVALID" },
  ];
  for (const testCase of cases) {
    const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", JSON.stringify(testCase.edits), "--json");
    assert.equal(result.code, 5, `${testCase.name}: exit ${result.code} (${result.stderr})`);
    assert.equal(result.out!.code, testCase.code, testCase.name);
    if (testCase.name === "unknown node") {
      assert.deepEqual(result.out!.candidates, ["template-node-1", "template-node-2", "template-node-3", "template-node-4"]);
    }
    const posts = f.requests.filter((req) => req.method === "POST" && (req.url === "/api/sessions" || req.url === "/api/history/import-local" || req.url === "/api/assets"));
    assert.equal(posts.length, 0, `${testCase.name}: no POST created`);
    assert.equal(f.requests.some((req) => req.method === "PUT"), false, `${testCase.name}: no PUT`);
  }
});

test("a refusal before submit also covers ambiguous selectors, bad json and shapes of template", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const badJson = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", "x", "--json");
  assert.equal(badJson.code, 5);
  assert.equal(badJson.out!.code, "WORKFLOW_EDIT_INVALID");
  // kind:text exists twice in the fake? No: i_text is the only text node, so kind:reference twice is the conflict pair.
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const conflict = await f.cli("plan", "template_threads", "--prompt", "p",
    "--edits", JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }, { node: "template-node-2", set: { images: [photoPath] } }]), "--json");
  assert.equal(conflict.code, 5);
  assert.equal(conflict.out!.code, "WORKFLOW_EDIT_CONFLICT");
  // A template with no image-load node: a reference edit has nothing to attach to.
  const noRefGraph = {
    nodes: THREADS_GRAPH.nodes.filter((node) => node.id !== "i_ref"),
    edges: THREADS_GRAPH.edges.filter((edge) => edge.source !== "i_ref" && edge.target !== "i_ref"),
  };
  const exportedNoRef = {
    nodes: EXPORTED_THREADS.nodes.filter((node) => !String(node.id).includes("template-node-2")),
    edges: EXPORTED_THREADS.edges.filter((edge) => edge.source !== "template-node-2" && edge.target !== "template-node-2"),
  };
  const fNoRef = await fixture(threadsRoutes({ graph: noRefGraph, exportGraph: exportedNoRef }));
  t.after(() => fNoRef.close());
  const missing = await fNoRef.cli("plan", "template_threads", "--prompt", "p",
    "--edits", JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]), "--json");
  assert.equal(missing.code, 5);
  assert.equal(missing.out!.code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
  assert.match(String(missing.out!.message), /image-load/);
  assert.equal(fNoRef.requests.some((req) => req.method === "PUT"), false);
});

test("kind:generator is ambiguous when two generator nodes feed each other", async (t) => {
  const twoGens = {
    nodes: [
      THREADS_GRAPH.nodes[0]!,
      { id: "i_gen1", type: "imageNode", position: { x: 1, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", n: 2 } },
      { id: "i_gen2", type: "imageNode", position: { x: 2, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", n: 2 } },
      THREADS_GRAPH.nodes[3]!,
    ],
    edges: [
      { id: "e1", source: "i_text", target: "i_gen1", sourceHandle: "output", targetHandle: "input" },
      { id: "e2", source: "i_gen1", target: "i_gen2", sourceHandle: "source-right", targetHandle: "img1" },
      { id: "e3", source: "i_gen2", target: "i_save", sourceHandle: "images-out", targetHandle: "images-in" },
    ],
  };
  const exported = {
    nodes: twoGens.nodes.map((node, index) => ({ ...node, id: `template-node-${index + 1}` })),
    edges: [
      { id: "te1", source: "template-node-1", target: "template-node-2", sourceHandle: "output", targetHandle: "input" },
      { id: "te2", source: "template-node-2", target: "template-node-3", sourceHandle: "source-right", targetHandle: "img1" },
      { id: "te3", source: "template-node-3", target: "template-node-4", sourceHandle: "images-out", targetHandle: "images-in" },
    ],
  };
  const f = await fixture(threadsRoutes({ graph: twoGens, exportGraph: exported }));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", JSON.stringify([{ node: "kind:generator", set: { n: 2 } }]), "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "WORKFLOW_EDIT_AMBIGUOUS");
  assert.equal(f.requests.some((req) => req.method === "PUT"), false);
});

test("an empty image-load node, or one the target does not read, is refused before the session", async (t) => {
  // No edits at all: the Threads image-load node is marked missing, so planning without photos is refused.
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const empty = await f.cli("plan", "template_threads", "--json");
  assert.equal(empty.code, 5);
  assert.equal(empty.out!.code, "WORKFLOW_REFERENCE_EMPTY");
  assert.deepEqual(empty.out!.nodes, ["i_ref"]);
  assert.equal(f.requests.some((req) => req.method === "PUT"), false);
  // size-only edit: still no photo for the empty node.
  const sizeOnly = await f.cli("plan", "template_threads", "--edits", JSON.stringify([{ node: "kind:generator", set: { size: "grok:1:1:1k" } }]), "--json");
  assert.equal(sizeOnly.code, 5);
  assert.equal(sizeOnly.out!.code, "WORKFLOW_REFERENCE_EMPTY");
  assert.equal(f.requests.filter((req) => req.url === "/api/sessions").length, 0);
});

test("a reference node wired away from the target is refused as not connected", async (t) => {
  const detached = {
    nodes: [
      { id: "i_text", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "saved prompt" } },
      { id: "i_ref", type: "referenceNode", position: { x: 1, y: 0 }, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
      { id: "i_image", type: "imageNode", position: { x: 2, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", n: 8 } },
    ],
    edges: [
      { id: "e1", source: "i_text", target: "i_image", sourceHandle: "output", targetHandle: "input" },
    ],
  };
  const exported = {
    nodes: detached.nodes.map((node, index) => ({ ...node, id: `template-node-${index + 1}` })),
    edges: [{ id: "te1", source: "template-node-1", target: "template-node-3", sourceHandle: "output", targetHandle: "input" }],
  };
  const f = await fixture(threadsRoutes({ graph: detached, exportGraph: exported }));
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const result = await f.cli("plan", "template_threads", "--prompt", "p",
    "--edits", JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]), "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "WORKFLOW_REFERENCE_NOT_CONNECTED");
  assert.equal(f.requests.some((req) => req.method === "PUT"), false);
});

test("an import or element failure surfaces stage and serverCode and leaves nothing behind", async (t) => {
  const fImport = await fixture(threadsRoutes({ importStatus: 400, importError: { error: "Only PNG, JPEG, or WebP is supported", code: "IMPORT_BAD_FORMAT" } }));
  t.after(() => fImport.close());
  const photoPath = join(fImport.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const bad = await fImport.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(bad.code, 5);
  assert.equal(bad.out!.code, "WORKFLOW_REFERENCE_ATTACH_FAILED");
  assert.equal(bad.out!.serverCode, "IMPORT_BAD_FORMAT");
  assert.equal(bad.out!.stage, "import");
  assert.equal(fImport.requests.some((req) => req.method === "POST" && req.url === "/api/sessions"), false);
  assert.equal(fImport.requests.some((req) => req.method === "PUT"), false);
  const fElement = await fixture(threadsRoutes({ elementStatus: 400, elementError: { error: "bad refs", code: "INVALID_ELEMENT_REFS" } }));
  t.after(() => fElement.close());
  const element = await fElement.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(element.code, 5);
  assert.equal(element.out!.code, "WORKFLOW_REFERENCE_ATTACH_FAILED");
  assert.equal(element.out!.serverCode, "INVALID_ELEMENT_REFS");
  assert.equal(element.out!.stage, "element");
  assert.equal(fElement.requests.some((req) => req.method === "POST" && req.url === "/api/sessions"), false);
  // The photo was already in the library when the element was refused: it is removed again.
  assert.deepEqual(deletesOf(fElement), ["/api/history/imported-1.png/permanent"]);
  assert.equal(element.out!.leftovers, undefined);
});

test("a second photo the app refuses removes the first one's library file", async (t) => {
  const f = await fixture(threadsRoutes({ importFailsOn: 2 }));
  t.after(() => f.close());
  const paths = [join(f.root, "a.png"), join(f.root, "b.png")];
  await writeFile(paths[0]!, fakePhoto("a"));
  await writeFile(paths[1]!, fakePhoto("b"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: paths } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "WORKFLOW_REFERENCE_ATTACH_FAILED");
  assert.equal(result.out!.stage, "import");
  assert.deepEqual(deletesOf(f), ["/api/history/imported-1.png/permanent"]);
  assert.equal(f.requests.some((req) => req.method === "POST" && (req.url === "/api/assets" || req.url === "/api/sessions")), false);
});

test("a plan the app refuses outright (the photo over the reference limit) removes the session, the element and the library file", async (t) => {
  const refusal = { status: 400, body: { error: { code: "REF_TOO_LARGE", message: "references[0] exceeds 7340032 bytes" } } };
  const f = await fixture(threadsRoutes({ runRefusal: refusal }));
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "REF_TOO_LARGE");
  assert.deepEqual(deletesOf(f), ["/api/sessions/s_new", "/api/assets/a_1", "/api/history/imported-1.png/permanent"]);
  assert.equal(result.out!.leftovers, undefined, "nothing is left, so nothing is reported");
});

test("what the app would not delete is named in the refusal, by file name and element id", async (t) => {
  const refusal = { status: 400, body: { error: { code: "REF_TOO_LARGE", message: "references[0] exceeds 7340032 bytes" } } };
  const options = { runRefusal: refusal, deleteAssetStatus: 500, deleteFileStatus: 500 };
  const f = await fixture(threadsRoutes(options));
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "REF_TOO_LARGE");
  assert.deepEqual(result.out!.leftovers, { files: ["imported-1.png"], elementIds: ["a_1"] });
  // The plain-text mode puts the same names in the message.
  const plain = await fixture(threadsRoutes(options));
  t.after(() => plain.close());
  const photoText = join(plain.root, "photo.png");
  await writeFile(photoText, fakePhoto("one"));
  const text = await plain.cli("plan", "template_threads", "--prompt", "p", "--edits", JSON.stringify([{ node: "kind:reference", set: { images: [photoText] } }]));
  assert.equal(text.code, 5);
  assert.match(text.stderr + text.stdout, /Left in the app, remove them there: library file imported-1\.png, element a_1\./);
});

test("a photo the app already removed (404) is not reported as left behind", async (t) => {
  const f = await fixture(threadsRoutes({ runRefusal: { status: 400, body: { error: { code: "REF_TOO_LARGE", message: "too big" } } }, deleteAssetStatus: 404, deleteFileStatus: 404 }));
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.out!.leftovers, undefined);
});

test("an accepted plan with photos keeps its element and library files", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, fakePhoto("one"));
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 0);
  assert.deepEqual(deletesOf(f), []);
});

test("photos absent from the plan are never submitted; the session is removed", async (t) => {
  const photo = fakePhoto("one");
  const storedSha = sha256hex(storedCopy(photo));
  const wrongHashes = threadsPlan((step) => (step === 4 ? [{ sha256: "different" }] : [{ sha256: storedSha }]));
  const f = await fixture(threadsRoutes({ plan: () => wrongHashes }));
  t.after(() => f.close());
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, photo);
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);
  const result = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(result.code, 5);
  assert.equal(result.out!.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  const ref = (result.out!.references as Array<Record<string, unknown>>)[0]!;
  assert.equal(ref.deliveredSteps, 7);
  assert.equal(ref.feedsSteps, 8);
  // The session goes, and so do the element and the library file made for the photo: a refused plan leaves nothing behind.
  assert.deepEqual(deletesOf(f), ["/api/sessions/s_new", "/api/assets/a_1", "/api/history/imported-1.png/permanent"]);
  assert.equal(result.out!.leftovers, undefined);
  const runs = f.requests.filter((req) => req.method === "POST" && req.url === "/api/runs");
  assert.equal(runs.length, 1, "only the dry run was sent, never a submit");
  // An old server whose plan carries no hashes at all: the message says to update HeiTuz.
  const noHashes = threadsPlan(() => []);
  const legacy = { ...noHashes, steps: noHashes.steps.map((step) => ({ ...step, inputs: undefined })) };
  const fOld = await fixture(threadsRoutes({ plan: () => legacy }));
  t.after(() => fOld.close());
  const old = await fOld.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(old.code, 5);
  assert.equal(old.out!.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.match(String(old.out!.message), /update HeiTuz/);
});

test("the classic no-edits plan on a template without image-load nodes keeps its old shape", async (t) => {
  const f = await fixture(templateRoutes([]));
  t.after(() => f.close());
  const result = await f.cli("plan", "template_8", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.equal(f.requests.some((req) => req.url === "/api/node-templates/template_8/export"), false);
  assert.equal("references" in (result.out as object), false);
  assert.equal("edits" in (result.out as object), false);
});

test("list describes the template nodes and their editable fields", async (t) => {
  const f = await fixture(threadsRoutes());
  t.after(() => f.close());
  const result = await f.cli("list", "--template", "template_threads", "--json");
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const workflows = result.out!.workflows as Array<Record<string, unknown>>;
  assert.equal(workflows.length, 1);
  const flow = workflows[0]!;
  assert.equal(flow.nodes, 4);
  const editNodes = flow.editNodes as Array<Record<string, unknown>>;
  assert.deepEqual(editNodes.map((node) => node.node), ["template-node-1", "template-node-2", "template-node-3", "template-node-4"]);
  assert.deepEqual(editNodes.map((node) => node.nodeId), ["i_text", "i_ref", "i_image", "i_save"]);
  assert.deepEqual(editNodes.map((node) => node.kind), ["text", "reference", "generator", "save"]);
  assert.deepEqual(editNodes.map((node) => node.editable), [["prompt"], ["images"], ["size", "n", "quality"], []]);
  const gen = editNodes[2]!;
  assert.deepEqual(gen.current, { provider: "grok", model: "grok-imagine-image-2.0", size: "1024x1024", n: 8, quality: null, qualities: ["low", "medium", "high"], inputCount: 2,
    inputs: [{ handle: "img1", from: "template-node-2", fromKind: "reference" }] });
  const ref = editNodes[1]!;
  assert.deepEqual(ref.current, { hasImage: false, imageCount: 0, elementName: null });
  const fMissing = await fixture(threadsRoutes());
  t.after(() => fMissing.close());
  const notFound = await fMissing.cli("list", "--template", "nope", "--json");
  assert.equal(notFound.code, 5);
  assert.equal(notFound.out!.code, "TEMPLATE_NOT_FOUND");
  const fNoExport = await fixture((req) => {
    if (req.url === "/api/node-templates/template_threads/export") return { status: 404, body: { error: { code: "NOT_FOUND", message: "no route" } } };
    return threadsRoutes()(req);
  });
  t.after(() => fNoExport.close());
  const noExport = await fNoExport.cli("list", "--template", "template_threads", "--json");
  assert.equal(noExport.code, 0, noExport.stderr);
  const noExportFlow = (noExport.out!.workflows as Array<Record<string, unknown>>)[0]!;
  assert.equal(noExportFlow.editNodes, null);
  assert.equal(noExportFlow.editNodesError, "NOT_FOUND", "the code the app answered with");
});

test("workflow status reads mpwPrompt and the image sidecars", async (t) => {
  // Sidecars live in a real folder under the fixture root; the server reports that folder as its path.
  let sidecarDir = "";
  const f = await fixture((req) => {
    if (req.url !== "/api/runs/wf_x_1") return undefined;
    return { body: { requestId: "wf_x_1", runId: "run_1", state: "succeeded", steps: [
      { stepId: "s1", nodeId: "i_mpw", nodeType: "mpw.enhance", state: "succeeded", reasonCode: null, reason: null,
        attempts: [{ attemptId: "att_1", state: "succeeded", stage: null, reasonCode: null, reason: null, resultText: "final mpw text", result: null, results: [] }] },
      { stepId: "s2", nodeId: "i_image", nodeType: "image.generate", state: "succeeded", reasonCode: null, reason: null,
        attempts: [{ attemptId: "att_2", state: "succeeded", stage: null, reasonCode: null, reason: null,
          result: { nodeId: "i_image", filename: "a.png", sha256: "s", bytes: 1, path: `${sidecarDir}/a.png` },
          results: [
            { nodeId: "i_image", filename: "a.png", sha256: "s", bytes: 1, path: `${sidecarDir}/a.png` },
            { nodeId: "i_image", filename: "b.png", sha256: "s", bytes: 1 },
          ] }] },
    ] } };
  });
  t.after(() => f.close());
  sidecarDir = join(f.root, "server-generated");
  await mkdir(sidecarDir, { recursive: true });
  await writeFile(join(sidecarDir, "a.png.json"), JSON.stringify({ prompt: "P", revisedPrompt: "R", refsCount: 1 }));
  const json = await f.cli("status", "wf_x_1", "--json");
  assert.equal(json.code, 0, json.stderr + json.stdout);
  assert.equal(json.out!.mpwPrompt, "final mpw text");
  const files = json.out!.files as Array<Record<string, unknown>>;
  assert.equal(files.length, 2);
  assert.deepEqual([files[0]!.prompt, files[0]!.revisedPrompt, files[0]!.refsCount], ["P", "R", 1]);
  assert.equal("prompt" in files[1]!, false);
  assert.equal("revisedPrompt" in files[1]!, false);
  assert.equal("refsCount" in files[1]!, false);
  // Without an MPW step, no mpwPrompt key at all.
  const fPlain = await fixture((req) => req.url !== "/api/runs/wf_x_1" ? undefined : { body: { requestId: "wf_x_1", runId: "run_1", state: "succeeded", steps: [
    { stepId: "s2", nodeId: "i_image", nodeType: "image.generate", state: "succeeded", reasonCode: null, reason: null,
      attempts: [{ attemptId: "att_2", state: "succeeded", stage: null, reasonCode: null, reason: null,
        result: { nodeId: "i_image", filename: "a.png", sha256: "s", bytes: 1 }, results: [{ nodeId: "i_image", filename: "a.png", sha256: "s", bytes: 1 }] }] },
  ] } });
  t.after(() => fPlain.close());
  const plain = await fPlain.cli("status", "wf_x_1", "--json");
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal("mpwPrompt" in (plain.out as object), false);
  // An MPW step that has produced no text yet: the key is there, with null.
  const pending = await fixture(statusFixtureRoutes(() => ({ state: "succeeded", path: false })));
  t.after(() => pending.close());
  const noText = await pending.cli("status", "wf_x_1", "--json");
  assert.equal(noText.out!.mpwPrompt, null);
});

/** The fake app also holds an element an earlier plan made and accepted for `photo`, with its stored file unchanged. */
function withCommittedElement(photo: Buffer, inner: ThreadsRoute): ThreadsRoute {
  const asset = { id: "a_old", kind: "element", name: "photo.png", filePath: "old.png", tags: ["imggen2.workflow-attach"],
    metadata: { elementKind: "scene", name: "photo.png", refs: ["old.png"],
      workflowAttach: { version: 1, committed: true, sources: [sha256hex(photo)], stored: [{ filename: "old.png", sha256: sha256hex(storedCopy(photo)) }] } } };
  return (req) => {
    if (req.method === "GET" && req.url!.startsWith("/api/assets?")) return { body: { assets: [asset], nextCursor: null } };
    if (req.method === "GET" && req.url === "/generated/old.png") return { bytes: storedCopy(photo) };
    return inner(req);
  };
}

test("plan --edits reuses an accepted element: nothing is imported or created, and a refused plan leaves it alone", async (t) => {
  const photo = fakePhoto("reuse");
  const stale = () => threadsPlan(() => []);
  const f = await fixture(withCommittedElement(photo, threadsRoutes({ plan: () => threadsPlan(() => [{ sha256: sha256hex(storedCopy(photo)) }]) })));
  const g = await fixture(withCommittedElement(photo, threadsRoutes({ plan: stale })));
  t.after(() => Promise.all([f.close(), g.close()]));
  const photoPath = join(f.root, "photo.png");
  await writeFile(photoPath, photo);
  const edits = JSON.stringify([{ node: "kind:reference", set: { images: [photoPath] } }]);

  const ok = await f.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(ok.code, 0, ok.stderr + ok.stdout);
  const written = (fx: { requests: RequestRecord[] }) => fx.requests.filter((req) => (req.method === "POST" && (req.url === "/api/history/import-local" || req.url === "/api/assets")) || req.method === "PATCH");
  assert.deepEqual(written(f), [], "no import, no element, no commit of a reused element");
  assert.equal(putNodesOf(f).get("i_ref")!.elementId, "a_old");
  assert.deepEqual(deletesOf(f).filter((url) => url.includes("a_old") || url.includes("old.png")), []);

  const refused = await g.cli("plan", "template_threads", "--prompt", "p", "--edits", edits, "--json");
  assert.equal(refused.code, 5, refused.stderr + refused.stdout);
  assert.equal(refused.out!.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.deepEqual(written(g), []);
  assert.deepEqual(deletesOf(g).filter((url) => url.includes("a_old") || url.includes("old.png")), [], "the reused element and file are not removed");
});

/** A template with a layers node: the studio writes no result into a template, so the node shows nothing. */
const SPLIT_TEMPLATE_GRAPH = (readByImage: boolean) => ({
  nodes: [
    { id: "n_base", type: "imageNode", position: { x: 0, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 1 } },
    { id: "n_layers", type: "layersNode", position: { x: 240, y: 0 }, data: { nodeType: "image-layers", layersSize: "2K", maxImages: 12, layersPrompt: "<bbox>0 0 500 500</bbox>" } },
    ...(readByImage ? [{ id: "n_edit", type: "imageNode", position: { x: 480, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 1 } }] : []),
  ],
  edges: [
    { id: "e_in", source: "n_base", target: "n_layers", sourceHandle: "image-out", targetHandle: "source-in" },
    ...(readByImage ? [{ id: "e_out", source: "n_layers", target: "n_edit", sourceHandle: "image-out", targetHandle: "img1" }] : []),
  ],
});

test("plan names a layers node and leaves it out of the plan; a node that reads one is refused before a session exists", async (t) => {
  const listed = await fixture(templateRoutes([], SPLIT_TEMPLATE_GRAPH(false)));
  t.after(() => listed.close());
  const ok = await listed.cli("plan", "template_8", "--json");
  assert.equal(ok.code, 0, ok.stderr + ok.stdout);
  assert.deepEqual(ok.out!.targets, ["n_base"], "the split node is no run target");
  assert.equal(ok.out!.splitNodes, 1);
  assert.deepEqual(ok.out!.splits, [{ nodeId: "n_layers", type: "image.layers", layersSize: "2K", maxImages: 12, textRecognition: false, layersPrompt: true, runsInApp: true }]);

  const refused = await fixture(templateRoutes([], SPLIT_TEMPLATE_GRAPH(true)));
  t.after(() => refused.close());
  const no = await refused.cli("plan", "template_8", "--json");
  assert.equal(no.code, 5, no.stderr + no.stdout);
  assert.equal(no.out!.code, "DERIVED_NODE_NOT_RUN");
  assert.deepEqual(refused.requests.filter((req) => req.url !== "/api/health" && !req.url.startsWith("/api/node-templates")).map((req) => req.method + " " + req.url), [], "no session, no save, no plan");
});

/** A template with a pick node on a layers node's list: the studio writes no result into a template, so the pick shows nothing. */
const PICK_TEMPLATE_GRAPH = (readByImage: boolean) => ({
  nodes: [
    { id: "n_base", type: "imageNode", position: { x: 0, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 1 } },
    { id: "n_layers", type: "layersNode", position: { x: 240, y: 0 }, data: { nodeType: "image-layers", layersSize: "2K", maxImages: 12 } },
    { id: "n_pick", type: "pickNode", position: { x: 480, y: 0 }, data: { nodeType: "image-pick", pickIndex: 2 } },
    ...(readByImage ? [{ id: "n_edit", type: "imageNode", position: { x: 720, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 1 } }] : []),
  ],
  edges: [
    { id: "e_in", source: "n_base", target: "n_layers", sourceHandle: "image-out", targetHandle: "source-in" },
    { id: "e_list", source: "n_layers", target: "n_pick", sourceHandle: "images-out", targetHandle: "images-in" },
    ...(readByImage ? [{ id: "e_out", source: "n_pick", target: "n_edit", sourceHandle: "image-out", targetHandle: "img1" }] : []),
  ],
});

test("plan names a pick node and leaves it out of the plan; a node that reads one is refused before a session exists", async (t) => {
  const listed = await fixture(templateRoutes([], PICK_TEMPLATE_GRAPH(false)));
  t.after(() => listed.close());
  const ok = await listed.cli("plan", "template_8", "--json");
  assert.equal(ok.code, 0, ok.stderr + ok.stdout);
  assert.deepEqual(ok.out!.targets, ["n_base"], "the pick node is no run target");
  assert.equal(ok.out!.pickNodes, 1);
  assert.deepEqual(ok.out!.picks, [{ nodeId: "n_pick", type: "image.pick", pickIndex: 2, runsInApp: true }]);

  const refused = await fixture(templateRoutes([], PICK_TEMPLATE_GRAPH(true)));
  t.after(() => refused.close());
  const no = await refused.cli("plan", "template_8", "--json");
  assert.equal(no.code, 5, no.stderr + no.stdout);
  assert.equal(no.out!.code, "DERIVED_NODE_NOT_RUN");
  assert.deepEqual(refused.requests.filter((req) => req.url !== "/api/health" && !req.url.startsWith("/api/node-templates")).map((req) => req.method + " " + req.url), [], "no session, no save, no plan");
});
