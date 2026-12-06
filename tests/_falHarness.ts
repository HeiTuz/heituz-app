import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { FAL_SEEDREAM55_MODEL } from "../lib/fal/models.ts";
import { createDbFalReceiptStore } from "../lib/fal/receipt.ts";
import type { RuntimeContext } from "../lib/runtimeContext.ts";
import type { AttemptRecord } from "../lib/engine/records.ts";
import type { EngineHooks } from "../lib/engine/core.ts";

/** A fal lane test: the real engine, the real lane code, an in-memory fake queue port, and a clock the test can move. */

export interface FalSetup {
  readonly fx: EngineFixture;
  readonly fake: FakeFalQueue;
  readonly png: Buffer;
  readonly clock: { now: number };
  session(nodeId?: string): ReturnType<EngineFixture["session"]>;
}

export async function falSetup(options: { context?: Partial<RuntimeContext>; hooks?: EngineHooks; dir?: string; fake?: FakeFalQueue } = {}): Promise<FalSetup> {
  const png = await tinyPng();
  const fake = options.fake ?? await FakeFalQueue.start(png);
  const clock = { now: Date.now() };
  const fx = await engineFixture({ ...(options.hooks ? { hooks: options.hooks } : {}), ...(options.dir ? { dir: options.dir } : {}), context: {
    falPort: fake.port(), falPollDelayMs: 0, falNow: () => clock.now, ...options.context } });
  return { fx, fake, png, clock, session: (nodeId) => fx.session(nodeId) };
}

export function fakeRes() {
  const res = { headersSent: false, writableEnded: false, statusCode: 0, body: undefined as unknown,
    status(code: number) { res.statusCode = code; return res; },
    json(value: unknown) { res.body = value; res.writableEnded = true; res.headersSent = true; return res; },
    setHeader() { return res; }, writeHead() { return res; }, write() { return true; }, end() { res.writableEnded = true; return res; } };
  return res;
}

export const falBody = (extra: Record<string, unknown> = {}) => ({ prompt: "a blue square", provider: "fal", model: FAL_SEEDREAM55_MODEL,
  size: "fal:1:1:1K", quality: "low", format: "png", async: true, ...extra });

export type SubmitInput = Parameters<EngineFixture["modules"]["submit"]["submitNodeRun"]>[0];

/** Submits a node run on a saved graph and drives it to wherever it ends; returns the created run and the attempt. */
export async function runFal(fx: EngineFixture, sess: ReturnType<EngineFixture["session"]>, requestId: string, extra: Record<string, unknown> = {}, input: Partial<SubmitInput> = {}) {
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId, body: falBody(extra),
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" }, ...input } as SubmitInput);
  if (outcome.kind !== "created") return { outcome, created: null, res: null, attempt: null };
  const created = outcome;
  const { launchNodeRun } = await import("../lib/engine/launch.ts");
  const res = fakeRes();
  await launchNodeRun({ ctx: fx.ctx, core: fx.core, run: created.run, attempt: created.attempt!, step: created.step, rawPrompt: "a blue square",
    res: res as never, mode: { async: true, stream: false }, startedAt: Date.now(), accepted: { requestId } });
  return { outcome, created, res, attempt: fx.modules.ledger.getAttempt(fx.core.db, created.attempt!.id)! as AttemptRecord };
}

export const attemptOf = (fx: EngineFixture, id: string): AttemptRecord => fx.modules.ledger.getAttempt(fx.core.db, id)!;
export const receiptOf = (attemptId: string) => createDbFalReceiptStore().read(attemptId);

/** "Look again" as the route does it: reconcile, take the attempt over, and run the GET-only look-up to its end. */
export async function lookAgain(s: FalSetup, attemptId: string) {
  const result = await s.fx.core.reconcile(attemptId);
  const { startFalLookup } = await import("../lib/fal/lookup.ts");
  const jobId = s.fx.modules.ledger.jobRequestIdOfAttempt(s.fx.core.db, attemptId)!;
  const started = result?.action === "needs-lookup" && s.fx.core.beginLookup(attemptId);
  if (started) await startFalLookup(s.fx.ctx, s.fx.core, jobId, attemptId);
  return { result, started, attempt: attemptOf(s.fx, attemptId) };
}

/** Waits until a condition holds (a poll of the fake queue), failing the test instead of hanging. */
export async function until(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
