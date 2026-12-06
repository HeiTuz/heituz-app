/**
 * Child process of classic-crash-recovery.test.ts: the classic routes (generate, edit, multimode) on a loopback server in
 * front of a fake provider, in one of two modes. Env: CRASH_DIR (app home), CRASH_MODE (crash | restart), CRASH_SURFACE
 * (generate | edit | multimode), CRASH_POINT.
 *
 *   crash    makes one request and SIGKILLs itself at CRASH_POINT: "provider-sent" (the provider has the request; the
 *            answer never comes) or an engine checkpoint name ("commit-intent-recorded"). A kill, not an exception: no
 *            finally block, no ledger update after it, exactly like a crashed app.
 *   restart  is the app started again on the same home: it recovers the ledger, then plays what a user does - the same
 *            request again, the same intent as a new request, the same intent naming the attempt in doubt - and writes
 *            what each answered to restart-report.json. The provider log is shared, so the parent can count every call.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import express from "express";
import sharp from "sharp";

const dir = process.env.CRASH_DIR!;
const mode = process.env.CRASH_MODE ?? "crash";
const surface = (process.env.CRASH_SURFACE ?? "generate") as "generate" | "edit" | "multimode";
const point = process.env.CRASH_POINT ?? "provider-sent";
const generatedDir = join(dir, "generated");
const callsLog = join(dir, "provider-calls.log");
mkdirSync(generatedDir, { recursive: true });
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = generatedDir;
process.env.IMGGEN2_LOG_LEVEL = "silent";

const kill = (): never => { process.kill(process.pid, "SIGKILL"); throw new Error("unreachable"); };

const { config } = await import("../config.ts");
config.storage.dbPath = join(dir, "sessions.db");
config.storage.generatedDir = generatedDir;
config.storage.recoveryDir = join(dir, "recovery");
const { RunCore } = await import("../lib/engine/core.ts");
const { setRunCoreForTests, runLedgerRecovery } = await import("../lib/engine/service.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { registerGenerateRoutes } = await import("../routes/generate.ts");
const { registerEditRoutes } = await import("../routes/edit.ts");
const { registerMultimodeRoutes } = await import("../routes/multimode.ts");
const { registerRunRoutes } = await import("../routes/runs.ts");

let armed = false;
const core = new RunCore({ hooks: { checkpoint(name) { if (armed && name === point) kill(); } } });
setRunCoreForTests(core);

const upstream = express();
upstream.use(express.json({ limit: "8mb" }));
upstream.post("/v1/responses", (_req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
  res.end();
});
let rendered = 0;
upstream.post(["/v1/images/generations", "/v1/images/edits"], async (_req, res) => {
  rendered += 1;
  appendFileSync(callsLog, "render\n");
  if (armed && point === "provider-sent") kill();
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: `#${(40 + rendered * 30).toString(16).padStart(2, "0")}8040` } }).png().toBuffer();
  res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
});
const provider = await new Promise<import("node:http").Server>((resolve) => { const s = upstream.listen(0, "127.0.0.1", () => resolve(s)); });
const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", kieApiKey: "kie-fixture", rootDir: dir,
  oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`, config: { ...config, storage: { ...config.storage, generatedDir } } });
const app = express();
app.use(express.json({ limit: "16mb" }));
registerGenerateRoutes(app, ctx);
registerEditRoutes(app, ctx);
registerMultimodeRoutes(app, ctx);
registerRunRoutes(app, ctx);
const server = await new Promise<import("node:http").Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const source = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).png().toBuffer()).toString("base64");
const PATHS = { generate: "/api/generate", edit: "/api/edit", multimode: "/api/generate/multimode" } as const;
const request = (requestId: string, extra: Record<string, unknown> = {}) => fetch(`${base}${PATHS[surface]}`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt: "classic crash prompt", quality: "low", size: "1024x1024", format: "png", moderation: "low", provider: "oauth",
    model: "gpt-6-luna", requestId, async: surface !== "edit", ...(surface === "edit" ? { image: source } : {}), ...(surface === "multimode" ? { maxImages: 1 } : {}), ...extra }),
});
const settle = async (requestId: string) => {
  for (let i = 0; i < 600; i++) {
    const view = await (await fetch(`${base}/api/runs/${requestId}`)).json() as { state?: string };
    if (view.state && !["planned", "running"].includes(view.state)) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`run ${requestId} did not settle`);
};

if (mode === "crash") {
  armed = true;
  const response = await request("req-crash");
  if (surface === "edit") await response.text(); else await response.json();
  await settle("req-crash");
  writeFileSync(join(dir, "completed-without-crash"), "1");
  process.exit(0);
}

// restart: a new process on the same home.
setRunCoreForTests(new RunCore());
await runLedgerRecovery();
const report: Record<string, unknown> = {};
const answer = async (response: Response) => ({ status: response.status, body: await response.json().catch(() => null) });
report.same = await answer(await request("req-crash"));
report.holds = await (await fetch(`${base}/api/runs/holds`)).json();
report.fresh = await answer(await request("req-fresh"));
const attemptId = ((report.holds as { holds: Array<{ attemptId: string }> }).holds[0] ?? {}).attemptId;
report.attemptId = attemptId ?? null;
if (attemptId) {
  report.anew = await answer(await request("req-anew", { supersedesAttemptIds: [attemptId] }));
  if (surface !== "edit") await settle("req-anew");
  report.holdsAfter = await (await fetch(`${base}/api/runs/holds`)).json();
}
writeFileSync(join(dir, "restart-report.json"), JSON.stringify(report));
server.close(); provider.close();
process.exit(0);
