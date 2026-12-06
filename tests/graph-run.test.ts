import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Workflow } from "../shared/workflow/schema.ts";
import type { SessionGraph } from "../bin/lib/workflowGraph.ts";

const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
class CommandExit extends Error {
  constructor(readonly code: number) { super(`command exit ${code}`); }
}
const command = (async () => {
  const output = await import("../bin/lib/output.ts");
  const namedExports = { ...output, fail: (opts: {
    json: boolean; code: string; message: string; extra?: Record<string, unknown>; exitCode?: number;
  }) => {
    output.json({ ok: false, code: opts.code, message: opts.message, ...opts.extra });
    throw new CommandExit(opts.exitCode ?? 2);
  }, exitFlushed: (code: number) => { throw new CommandExit(code); } };
  mock.module(`${repo}/bin/lib/output.ts`, { namedExports });
  mock.module(`${repo}/bin/lib/output.js`, { namedExports });
  return import("../bin/commands/graph.ts");
})();
const node = (id: string, type: string, params: Record<string, unknown> = {}) => ({
  id, type, typeVersion: 1, params, ui: { x: 0, y: 0 },
});
const edge = (source: string, port: string, target: string, input: string) => ({
  from: { node: source, port }, to: { node: target, port: input }, index: 0,
});
const workflow: Workflow = {
  schema: "imggen2.workflow/1", exposed: [],
  nodes: [node("a", "image.generate", { prompt: "first" }), node("b", "image.generate", { prompt: "last" }),
    node("save", "image.save"), node("prompt", "text.input", { prompt: "fixture text" }), node("text", "text.save")],
  edges: [edge("a", "image", "b", "source"), edge("b", "images", "save", "images"), edge("prompt", "text", "text", "prompt")],
};
const withVideo: Workflow = { ...workflow,
  nodes: [...workflow.nodes, node("v", "video.generate", { prompt: "waves" })],
  edges: [...workflow.edges, edge("b", "image", "v", "refs")],
};
type Failure = "none" | "image" | "unknown" | "video" | "video-empty" | "submit";
interface State {
  graph: SessionGraph | null;
  version: number;
  failure: Failure;
  requestId: string;
  posts: number;
  plans: number;
  videos: number;
  requests: number;
}

function runView(state: State) {
  const bad = state.failure === "image" || state.failure === "unknown";
  return { requestId: state.requestId, runId: "run-fixture", state: state.failure === "unknown" ? "blocked_unknown" : bad ? "failed" : "succeeded",
    steps: ["a", "b"].map((id) => {
      const failed = bad && id === "b";
      const status = failed ? state.failure === "unknown" ? "unknown" : "failed" : "succeeded";
      const result = failed ? null : { nodeId: id, filename: `${id}.png`, path: "/server-only/path.png" };
      return { nodeId: id, nodeType: "image.generate", state: status, reasonCode: null, reason: null,
        attempts: [{ state: status, stage: null, reasonCode: failed ? "REQUEST_FAILED" : null,
          reason: failed ? "fixture failed" : null, result, results: result ? [result] : [] }] };
    }) };
}

function runs(req: IncomingMessage, res: ServerResponse, state: State, body: Record<string, unknown>): unknown {
  if (req.method !== "POST") return runView(state);
  state.requestId = String(body.requestId);
  assert.equal(body.graphVersion, state.version);
  assert.deepEqual(body.targets, ["b"]);
  assert.equal(body.mode, "upstream");
  if (body.dryRun) {
    state.plans++;
    return { requestId: body.requestId, planHash: "fixture-hash", summary: { estimate: { spend: 2 } },
      steps: ["a", "b"].map((nodeId) => ({ nodeId, nodeType: "image.generate", disposition: "run", lane: { billing: "account" } })) };
  }
  state.posts++;
  assert.equal(body.expectedPlanHash, "fixture-hash");
  if (state.failure === "submit") { res.destroy(); return null; }
  return { requestId: body.requestId, runId: "run-fixture" };
}

async function handle(req: IncomingMessage, res: ServerResponse, state: State) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString() || "{}";
  const body: Record<string, unknown> = JSON.parse(raw);
  state.requests++;
  let answer: unknown = {};
  if (req.url === "/api/health") answer = { ok: true, app: "imggen2" };
  else if (req.url === "/api/sessions") answer = { session: { id: "fixture" } };
  else if (req.url === "/api/sessions/fixture/graph") {
    state.graph = JSON.parse(raw); state.version++; answer = { graphVersion: state.version };
  } else if (req.url === "/api/sessions/fixture") answer = { session: { ...state.graph, graphVersion: state.version } };
  else if (req.url?.startsWith("/api/runs")) answer = runs(req, res, state, body);
  else if (req.url === "/api/video/generate") {
    state.videos++;
    assert.equal(body.provider, "grok");
    if (body.sourceFilename !== undefined) assert.equal(body.sourceFilename, "b.png");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = state.failure === "video" ? "error" : "done";
    const data = state.failure === "video" ? { code: "VIDEO_FAILED", error: "fixture video failed" }
      : state.failure === "video-empty" ? {} : { filename: "clip.mp4", jobId: "video-job" };
    res.end(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); return;
  } else if (req.url?.startsWith("/generated/")) {
    res.end("fixture image"); return;
  } else { res.writeHead(404); answer = { error: { code: "REQUEST_FAILED", message: req.url } }; }
  if (!res.destroyed) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(answer)); }
}

async function capture(args: string[], stdin?: string) {
  const { runGraph } = await command;
  let stdout = "", stderr = "", code = 0;
  const out = mock.method(process.stdout, "write", (chunk: string | Uint8Array) => { stdout += chunk; return true; });
  const err = mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { stderr += chunk; return true; });
  const input = mock.method(process.stdin, Symbol.asyncIterator, async function* () { yield Buffer.from(stdin ?? ""); });
  try { await runGraph(args); }
  catch (error) { if (!(error instanceof CommandExit)) throw error; code = error.code; }
  finally { out.mock.restore(); err.mock.restore(); input.mock.restore(); }
  return { code, stdout, stderr };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "graph-run-"));
  const state: State = { graph: null, version: 0, failure: "none", requestId: "", posts: 0, plans: 0, videos: 0, requests: 0 };
  const server = createServer((req, res) => { void handle(req, res, state); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const input = join(root, "workflow.json");
  await writeFile(input, JSON.stringify(workflow));
  return { root, state, input, base, cli: (args: string[], stdin?: string) => capture([...args, "--server", base], stdin),
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function dryRunAndLock(f: Fixture) {
  const dry = await f.cli(["run", f.input, "--json"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const answer = JSON.parse(dry.stdout);
  assert.equal(answer.dryRun, true);
  assert.deepEqual(answer.steps.map((step: { kind: string; node: string }) => [step.kind, step.node]),
    [["image", "a"], ["image", "b"], ["save", "save"], ["save", "text"]]);
  assert.equal(answer.plan.planHash, "fixture-hash");
  assert.equal(f.state.posts, 0);
  const before = f.state.requests;
  const fal = { ...workflow, nodes: [...workflow.nodes, node("locked", "video.fal", { falModel: "grok-imagine-video-1.5" })] };
  const locked = await f.cli(["run", "-", "--yes", "--json"], JSON.stringify(fal));
  assert.equal(locked.code, 2, locked.stdout);
  assert.equal(JSON.parse(locked.stdout).code, "FAL_BETA_LOCKED");
  assert.deepEqual(JSON.parse(locked.stdout).nodes, ["locked"]);
  assert.equal(f.state.requests, before);
}

async function imageAndSave(f: Fixture) {
  const out = join(f.root, "out");
  const result = await f.cli(["run", "-", "--yes", "--out-dir", out, "--json"], JSON.stringify(withVideo));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.ok, true);
  assert.equal(answer.steps[0].runId, "run-fixture");
  assert.equal(answer.steps[2].jobId, "video-job");
  assert.equal(await readFile(join(out, "b.png"), "utf8"), "fixture image");
  assert.equal(await readFile(join(out, "text.txt"), "utf8"), "fixture text");
  assert.equal(answer.files.find((file: { filename: string }) => file.filename === "b.png").path, join(out, "b.png"));
  await writeFile(join(out, "b.png"), "different");
  const conflict = await f.cli(["run", f.input, "--yes", "--out-dir", out, "--json"]);
  assert.equal(conflict.code, 6, conflict.stdout);
  assert.equal(JSON.parse(conflict.stdout).failedStep.node, "save");
  assert.equal(await readFile(join(out, "b.png"), "utf8"), "different");
}

async function failures(f: Fixture) {
  for (const [failure, exit, failedNode] of [
    ["image", 1, "b"], ["unknown", 9, "b"], ["video", 1, "v"], ["video-empty", 9, "v"], ["submit", 9, "b"],
  ] as const) {
    f.state.failure = failure;
    const result = await f.cli(["run", "-", "--yes", "--json"], JSON.stringify(withVideo));
    assert.equal(result.code, exit, result.stdout + result.stderr);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.ok, false);
    assert.equal(answer.failedStep.node, failedNode);
    assert.ok(answer.steps[0].requestId);
    if (failure !== "submit") assert.equal(answer.steps[0].state, "succeeded");
    if (failure.startsWith("video")) assert.equal(answer.steps[1].runId, "run-fixture");
  }
  f.state.failure = "none";
}

async function videoOnly(f: Fixture) {
  const graph = { ...workflow, nodes: [node("v", "video.generate", { prompt: "waves" })], edges: [] };
  const plans = f.state.plans;
  const dry = await f.cli(["run", "-", "--json"], JSON.stringify(graph));
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.equal(JSON.parse(dry.stdout).dryRun, true);
  assert.equal(f.state.plans, plans);
  const done = await f.cli(["run", "--session", "fixture", "--yes", "--json"]);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const result = JSON.parse(done.stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((step: { kind: string; state: string }) => [step.kind, step.state]), [["video", "succeeded"]]);
  const invalid = await f.cli(["run", "--json"]);
  assert.equal(invalid.code, 2);
  assert.equal(JSON.parse(invalid.stdout).code, "INVALID_ARGUMENT");
}

test("graph run plans without submission, locks fal, executes images/video/save, and preserves failed step receipts through the CLI", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  await dryRunAndLock(f);
  await imageAndSave(f);
  await failures(f);
  await videoOnly(f);
});
