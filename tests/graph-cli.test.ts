import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { mock, test } from "node:test";

const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const scratch = tmpdir();
class CommandExit extends Error {
  constructor(readonly code: number) { super(`command exit ${code}`); }
}
const graphCommand = (async () => {
  const output = await import("../bin/lib/output.ts");
  const namedExports = { ...output, fail: (opts: {
    json: boolean; code: string; message: string; extra?: Record<string, unknown>; exitCode?: number;
  }) => {
    if (opts.json) output.json({ ok: false, code: opts.code, message: opts.message, ...opts.extra });
    else output.err(opts.message);
    throw new CommandExit(opts.exitCode ?? 2);
  }, exitFlushed: (code: number) => { throw new CommandExit(code); } };
  mock.module(`${repo}/bin/lib/output.ts`, { namedExports });
  mock.module(`${repo}/bin/lib/output.js`, { namedExports });
  return import("../bin/commands/graph.ts");
})();
const workflow = {
  schema: "imggen2.workflow/1",
  nodes: [
    { id: "first", type: "image.generate", typeVersion: 1, params: { prompt: "first" }, ui: { x: 10, y: 20 } },
    { id: "final", type: "image.generate", typeVersion: 1, params: { prompt: "final" }, ui: { x: 50, y: 80 } },
  ],
  edges: [{ from: { node: "first", port: "image" }, to: { node: "final", port: "source" }, index: 0 }],
  exposed: [],
};
type Graph = { nodes: unknown[]; edges: unknown[] };
type RecordRequest = { method: string; url: string; body: Record<string, unknown>; ifMatch?: string };

async function fixture(nested = false, conflict = false) {
  const home = await mkdtemp(join(scratch, "home-"));
  const input = join(home, "workflow.json");
  await writeFile(input, JSON.stringify(workflow));
  const sessions = new Map<string, { graphVersion: number; graph?: Graph }>();
  sessions.set("existing", { graphVersion: 7 });
  const requests: RecordRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const entry = { method: req.method ?? "GET", url: req.url ?? "/", body, ifMatch: req.headers["if-match"] };
    requests.push(entry);
    let status = 200, answer: unknown;
    const id = decodeURIComponent(entry.url.split("/")[3] ?? "");
    const current = sessions.get(id);
    if (entry.url === "/api/health") answer = { ok: true, app: "imggen2" };
    else if (entry.url === "/api/sessions" && entry.method === "POST") {
      sessions.set("created", { graphVersion: 0 });
      answer = { session: { id: "created" } };
    } else if (entry.url === "/api/runs") {
      const saved = sessions.get(body.sessionId);
      if (!saved?.graph || body.graphVersion !== saved.graphVersion || body.dryRun !== true
        || body.mode !== "upstream" || typeof body.requestId !== "string") {
        status = 400; answer = { error: { code: "INVALID_RUN", message: "bad dryRun" } };
      } else answer = { requestId: body.requestId, planHash: "fixture-plan", steps: [{ nodeId: body.targets[0] }],
        accounts: [{ account: "fixture", ready: true }] };
    } else if (!current) {
      status = 404; answer = { error: { code: "SESSION_NOT_FOUND", message: "missing" } };
    } else if (entry.method === "DELETE") {
      sessions.delete(id); answer = { ok: true };
    } else if (entry.method === "PUT") {
      if (conflict || entry.ifMatch !== `"${current.graphVersion}"`) {
        status = 412;
        answer = { error: { code: "GRAPH_VERSION_CONFLICT", message: "conflict", details: { currentVersion: 9 } } };
      } else {
        current.graph = body; current.graphVersion++;
        answer = { graphVersion: current.graphVersion };
      }
    } else answer = { session: nested
      ? { graph: current.graph ? { ...current.graph, version: current.graphVersion } : undefined, graphVersion: current.graphVersion }
      : { ...current.graph, graphVersion: current.graphVersion } };
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  return { home, input, sessions, requests, async cli(args: string[], stdin?: string) {
    const childHome = await mkdtemp(join(home, "cli-"));
    const argv = [...args, "--server", base];
    const { runGraph } = await graphCommand;
    let stdout = "", stderr = "", code = 0;
    const previousHome = process.env.HOME, previousGuard = process.env.IMGGEN2_NO_DEFAULT_SERVER;
    process.env.HOME = childHome;
    process.env.IMGGEN2_NO_DEFAULT_SERVER = "1";
    const out = mock.method(process.stdout, "write", (chunk: string | Uint8Array) => { stdout += chunk; return true; });
    const err = mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { stderr += chunk; return true; });
    const input = mock.method(process.stdin, Symbol.asyncIterator, async function* () { yield Buffer.from(stdin ?? ""); });
    try { await runGraph(argv); }
    catch (error) {
      if (!(error instanceof CommandExit)) throw error;
      code = error.code;
    } finally {
      out.mock.restore(); err.mock.restore(); input.mock.restore();
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousGuard === undefined) delete process.env.IMGGEN2_NO_DEFAULT_SERVER; else process.env.IMGGEN2_NO_DEFAULT_SERVER = previousGuard;
    }
    console.log(JSON.stringify({ command: `runGraph(${JSON.stringify(argv)})`, home: childHome,
      ...(stdin ? { stdin } : {}), code, stdout, stderr }));
    return { code, stdout, stderr };
  }, async close() {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } };
}

test("catalog returns the agent node contract without server access", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  const result = await f.cli(["catalog", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  const catalog = JSON.parse(result.stdout);
  assert.equal(catalog.schema, workflow.schema);
  assert.equal(catalog.types.find((node: { type: string }) => node.type === "image.generate").execution, "image-run");
  assert.equal(f.requests.length, 0);
});

test("validate reads file and stdin and reports strict issues with exit two", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  for (const args of [["validate", f.input, "--json"], ["validate", "-", "--json"]]) {
    const result = await f.cli(args, args[1] === "-" ? JSON.stringify(workflow) : undefined);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, issues: [] });
  }
  const result = await f.cli(["validate", "-", "--json"], JSON.stringify({ ...workflow, schema: "wrong" }));
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).issues[0].code, "SCHEMA_INVALID");
  assert.equal(f.requests.length, 0);
});

test("save creates a session and preserves logical graph through export and file output", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  const save = await f.cli(["save", "-", "--title", "Fixture", "--json"], JSON.stringify(workflow));
  assert.equal(save.code, 0, save.stderr);
  assert.deepEqual(JSON.parse(save.stdout), { ok: true, sessionId: "created", graphVersion: 1, nodes: 2, edges: 1 });
  const exported = await f.cli(["export", "--session", "created", "--json"]);
  assert.equal(exported.code, 0, exported.stderr);
  assert.deepEqual(JSON.parse(exported.stdout), workflow);
  const output = join(f.home, "exported.json");
  const file = await f.cli(["export", "--session", "created", "-o", output, "--json"]);
  assert.equal(file.code, 0, file.stderr);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), workflow);
  assert.equal(JSON.parse(file.stdout).path, output);
});

for (const nested of [false, true]) test(`save and plan use ${nested ? "nested" : "flat"} saved version and final targets`, async (t) => {
  const f = await fixture(nested); t.after(() => f.close());
  const save = await f.cli(["save", f.input, "--session", "existing", "--json"]);
  assert.equal(save.code, 0, save.stderr);
  assert.equal(JSON.parse(save.stdout).graphVersion, 8);
  const plan = await f.cli(["plan", "--session", "existing", "--json"]);
  assert.equal(plan.code, 0, plan.stderr);
  assert.deepEqual(JSON.parse(plan.stdout).targets, ["final"]);
  assert.deepEqual(JSON.parse(plan.stdout).steps, [{ nodeId: "final" }]);
  const selected = await f.cli(["plan", "--session", "existing", "--targets", "first,final", "--json"]);
  assert.equal(selected.code, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout).targets, ["first", "final"]);
});

test("save conflict returns details and removes only its newly created session", async (t) => {
  const f = await fixture(false, true); t.after(() => f.close());
  const result = await f.cli(["save", f.input, "--json"]);
  assert.notEqual(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout).details, { currentVersion: 9 });
  assert.equal(f.sessions.has("created"), false);
  assert.equal(f.sessions.has("existing"), true);
});

test("invalid arguments and malformed input return fail JSON without contacting a server", async (t) => {
  const f = await fixture(); t.after(() => f.close());
  for (const args of [["plan", "--json"], ["catalog", "--bogus", "--json"], ["unknown", "--json"],
    ["save", "-", "--json"], ["export", "--session", "existing", "--out", "--json"]]) {
    const result = await f.cli(args, "{");
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).ok, false);
  }
  assert.equal(f.requests.length, 0);
});
