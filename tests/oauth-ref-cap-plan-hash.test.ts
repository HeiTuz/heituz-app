import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import type { RuntimeContext } from "../lib/runtimeContext.ts";
import type { PlannedStep } from "../lib/engine/planning/types.ts";

/**
 * The GPT (oauth) lane's reference ceiling was raised from 5 to 16 (lib/oauthImages.ts `OAUTH_MAX_EDIT_IMAGES`, and the
 * `limits.maxRefCount` default 16). A request carrying five references or fewer must be untouched by that change: the
 * same graph and inputs must plan to the same `planHash` and the same request snapshot (`referenceDigests`), whichever
 * cap the server runs with. This pins that through the plan-only path (`planRun`), so nothing is ever sent to a lane.
 * The Grok lane's own cap of 5 must still trim, and 16/17 references pin the new ceiling.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-oauth-ref-cap-"));

const { engineFixture } = await import("./_engineFixture.ts");
const { planRun, clientSnapshotOf } = await import("../lib/engine/runPlanner.ts");
const { seedGrokAuth } = await import("./_grokAuthFixture.ts");
type EngineFixture = Awaited<ReturnType<typeof engineFixture>>;

let fx: EngineFixture;

before(async () => {
  // The seeded grok session and the throwaway config dir before it: the grok lane's admission reads this file.
  seedGrokAuth({ configDir: DIR });
  fx = await engineFixture({ dir: DIR, context: { grokAuthConfigDir: DIR } });
});

after(async () => {
  await fx.close();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PANEL = { quality: "low", size: "1024x1024", format: "png", moderation: "low" };
const sha = (b64: string) => createHash("sha256").update(b64).digest("hex");

/** The same runtime context, with the app-wide reference cap the server was started under. */
const ctxAt = (maxRefCount: number): RuntimeContext => ({
  ...fx.ctx, config: { ...fx.ctx.config, limits: { ...fx.ctx.config.limits, maxRefCount } },
});

/** Distinct 4x4 PNGs: the red channel separates the first eight, the green channel the batches of eight after them. */
const distinct = async (count: number) => Promise.all(Array.from({ length: count }, async (_, index) =>
  (await sharp({ create: { width: 4, height: 4, channels: 3,
    background: { r: 10 + (index % 8) * 30, g: 40 + Math.floor(index / 8) * 60, b: 90 } } }).png().toBuffer()).toString("base64")));

interface Planned { readonly planHash: string; readonly digests: string[] }

let counter = 0;

/** Plans one image node of a fresh session with these references; nothing is committed and nothing is sent. */
async function plan(ctx: RuntimeContext, provider: string, model: string, references: string[]): Promise<Planned> {
  const label = `${++counter}`;
  const sess = fx.session(`n_${label}`, { prompt: "a harbour at dusk", provider, model, size: "1024x1024" });
  const result = await planRun({ ctx, core: fx.core, submission: {
    sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node",
    requestId: `ref-cap-${label}`, settings: PANEL, nodeInputs: { [sess.nodeId]: { references } } } });
  if (result.ok === false) assert.fail(`the plan was rejected: ${JSON.stringify(result.rejection)}`);
  const step = result.planned.steps.find((candidate): candidate is PlannedStep => candidate.kind === "image");
  assert.ok(step, "the plan has an image step");
  const snapshot = clientSnapshotOf(step) as { referenceDigests: string[] };
  return { planHash: result.planned.plan.planHash, digests: [...snapshot.referenceDigests] };
}

describe("the oauth reference cap does not enter the plan of a small request", () => {
  for (const count of [1, 3, 5]) {
    it(`${count} reference(s): maxRefCount 5 and 16 plan to exactly the same hash and snapshot`, async () => {
      const refs = await distinct(count);
      const atFive = await plan(ctxAt(5), "oauth", "gpt-6-luna", refs);
      const atSixteen = await plan(ctxAt(16), "oauth", "gpt-6-luna", refs);
      assert.equal(atFive.planHash, atSixteen.planHash, "planHash");
      assert.equal(atFive.digests.length, count, "every reference is kept");
      assert.deepEqual(atFive.digests, refs.map(sha), "the references, in order, as digests");
      assert.deepEqual(atSixteen, atFive, "the whole plan snapshot");
    });
  }

  it("planning the same request twice gives the same plan hash (determinism control)", async () => {
    const refs = await distinct(5);
    const first = await plan(fx.ctx, "oauth", "gpt-6-luna", refs);
    const again = await plan(fx.ctx, "oauth", "gpt-6-luna", refs);
    assert.equal(first.planHash, again.planHash);
    assert.deepEqual(again, first);
  });
});

describe("the new ceiling", () => {
  it("16 references all stay at the default cap; a 17th is dropped", async () => {
    const refs = await distinct(17);
    const sixteen = await plan(fx.ctx, "oauth", "gpt-6-luna", refs.slice(0, 16));
    assert.equal(sixteen.digests.length, 16, "the old cap of 5 no longer trims a 16-image request");
    assert.deepEqual(sixteen.digests, refs.slice(0, 16).map(sha));

    const seventeen = await plan(fx.ctx, "oauth", "gpt-6-luna", refs);
    assert.deepEqual(seventeen.digests, refs.slice(0, 16).map(sha), "the first sixteen, in order");
  });

  it("the Grok lane still keeps five: six references are trimmed to the first five", async () => {
    const refs = await distinct(6);
    const grok = await plan(fx.ctx, "grok", "grok-imagine-image-2.0", refs);
    assert.equal(grok.digests.length, 5);
    assert.deepEqual(grok.digests, refs.slice(0, 5).map(sha));
  });
});
