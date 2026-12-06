import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { activeMpwSource, freezeActiveMpwSource, resetActiveMpwSourceForTests } from "../lib/mpw/active.ts";
import { bundledMpwSource, type MpwBundleSource } from "../lib/mpw/bundle.ts";
import { createInstalledClaudeEnhancer, createLazyInstalledClaudeEnhancer } from "../lib/mpw/installed-claude.ts";
import type { ClaudeEnhancementPlan } from "../lib/mpw/local-claude.ts";
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from "../lib/mpw/installed-policy.ts";
import { PINNED_MPW } from "../lib/mpw/pinned.ts";
import { hashCanonical, sha256Text } from "../lib/engine/hash.ts";
import { computeMpwInputHash, computeMpwRequestHash, mpwStepParams, pinMpwLane } from "../lib/engine/mpw/spec.ts";
import { chainStartText, promptWishOf } from "../lib/engine/planning/mpwDraft.ts";
import type { Scope } from "../lib/engine/planning/scope.ts";
import type { PlanInput } from "../shared/index.ts";
import { writeMpwFixtureBundle } from "./_mpwBundleFixture.mjs";

/**
 * One MPW per process (lib/mpw/active.ts): the server loader, the Claude lane and the plan hashes read the same source.
 * With the shipped payload active - the only case today - nothing a plan is identified by moves.
 */

const work = realpathSync(mkdtempSync(join(tmpdir(), "imggen2-mpw-active-")));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
afterEach(() => resetActiveMpwSourceForTests());
let counter = 0;
const fresh = (name: string) => join(work, `${name}-${counter++}`);

// A version no shipped payload has, so a consumer that still read the pin in code would be told apart.
const OTHER_VERSION = "97.0.1";
const otherBundle = (name: string): Promise<MpwBundleSource> => writeMpwFixtureBundle(fresh(name), { version: OTHER_VERSION, reference: true });

/** The image node "image" with one enabled prompt step, as much of a planner scope as the prompt wish reads. */
const scope = {
  ctx: {},
  chains: new Map([["image", { chain: { text: { id: "text", type: "text.input", params: { prompt: "a harbour at dusk" } } },
    selections: [{ node: { id: "mpw", type: "mpw.enhance", params: {} }, enabled: true, engine: "codex", model: "gpt-6-luna" }] }]]),
  consumers: new Map([["image", { node: { id: "image", type: "image.generate", params: { provider: "oauth" } }, parts: { outputSize: "1024x1024" } }]]),
} as unknown as Scope;

type StepSpec = Parameters<typeof mpwStepParams>[0];
const SPECS: StepSpec[] = [
  { engine: "codex", model: "gpt-6-luna", outputSize: undefined, references: [] },
  { engine: "claude", model: "sonnet", outputSize: "1536x1024",
    references: [{ role: "reference", name: "Reference 1" }, { role: "element-reference", name: "Mina", notes: "red coat" }],
    target: { provider: "oauth", model: "gpt-image-2", promptMaxChars: 4000, selfExpansion: "none" }, variation: { index: 2, count: 4, spread: "moderate" } },
];
const INPUTS: PlanInput[] = [
  { port: "prompt", index: 0, type: "text", sha256: sha256Text("a harbour at dusk"), fromNode: "text", fromPort: "text" },
  { port: "refs", index: 0, type: "image", sha256: null, pendingFrom: "f".repeat(64), fromNode: "parent", fromPort: "image" },
];

/** The step identity as it was computed before the active source existed: the same expressions, with the pin in code. */
const before = {
  params: (spec: StepSpec) => ({
    engine: spec.engine, model: spec.model, outputSize: spec.outputSize ?? null,
    ...(spec.target ? { target: { provider: spec.target.provider, model: spec.target.model, promptMaxChars: spec.target.promptMaxChars, selfExpansion: spec.target.selfExpansion } } : {}),
    ...(spec.variation ? { variation: spec.variation } : {}),
    references: spec.references.map((reference) => ({ role: reference.role, name: reference.name ?? null, notes: reference.notes ?? null })),
    mpw: { version: PINNED_MPW.version },
  }),
  bindable: ({ port, index, type, sha256, pendingFrom }: PlanInput) => ({ port, index, type, sha256, pendingFrom }),
  inputHash: (params: Record<string, unknown>) => hashCanonical({ nodeType: "mpw.enhance", typeVersion: 1, params, inputs: INPUTS.map(before.bindable) }),
  requestHash: (params: Record<string, unknown>, lane: { provider: string; model: string; renderer: string | null }) =>
    hashCanonical({ lane: { provider: lane.provider, model: lane.model, renderer: lane.renderer }, params, inputs: INPUTS.map(before.bindable) }),
  promptWish: () => hashCanonical({ text: sha256Text(chainStartText(scope, "image")), outputSize: "1024x1024",
    mpw: [{ engine: "codex", model: "gpt-6-luna" }], version: PINNED_MPW.version }),
};

describe("the active MPW source", () => {
  it("is the shipped payload until it is fixed, then the fixed one, and is fixed once", () => {
    assert.deepEqual(activeMpwSource(), bundledMpwSource());
    assert.equal(activeMpwSource().pin, PINNED_MPW);

    const given = { root: fresh("given"), pin: { version: OTHER_VERSION, manifestSha256: "a".repeat(64) } };
    freezeActiveMpwSource(given);
    assert.deepEqual(activeMpwSource(), { root: given.root, pin: { version: OTHER_VERSION, manifestSha256: "a".repeat(64) } });
    assert.equal(activeMpwSource(), activeMpwSource(), "every reader gets the same source");

    assert.throws(() => freezeActiveMpwSource(bundledMpwSource()), /already fixed/);
    assert.throws(() => freezeActiveMpwSource(given), /already fixed/, "the same source again is still a second call");
    assert.equal(activeMpwSource().root, given.root, "a refused call changes nothing");

    // What was handed over cannot be moved afterwards, from either side.
    given.pin.version = "0.0.0";
    given.root = fresh("moved");
    assert.equal(activeMpwSource().pin.version, OTHER_VERSION);
    assert.notEqual(activeMpwSource().root, given.root);
    assert.throws(() => { (activeMpwSource().pin as { version: string }).version = "0.0.0"; }, TypeError);
    assert.throws(() => { (activeMpwSource() as { root: string }).root = "/elsewhere"; }, TypeError);

    resetActiveMpwSourceForTests();
    assert.deepEqual(activeMpwSource(), bundledMpwSource());
  });

  for (const state of ["not fixed yet", "fixed to the shipped payload, as the server does at start"] as const) {
    it(`keeps every MPW step hash and the prompt wish as they were while the shipped payload is active (${state})`, () => {
      if (state !== "not fixed yet") freezeActiveMpwSource(bundledMpwSource());
      for (const spec of SPECS) {
        const params = mpwStepParams(spec);
        const expected = before.params(spec);
        assert.deepEqual(params, expected);
        assert.equal(computeMpwInputHash(params, INPUTS), before.inputHash(expected));
        const lane = pinMpwLane(spec.engine, spec.model);
        assert.equal(computeMpwRequestHash(params, INPUTS, lane), before.requestHash(expected, lane));
      }
      assert.equal(promptWishOf(scope, "image"), before.promptWish());
    });
  }

  it("is fixed by the server once, to what the start decision gives, before its context and routes exist", () => {
    const server = readFileSync(fileURLToPath(new URL("../server.ts", import.meta.url)), "utf8");
    assert.equal(server.split("freezeActiveMpwSource(").length - 1, 1, "one call");
    const start = server.indexOf("export async function startServer(");
    // The decision (lib/mpw/startup.ts) is the shipped payload unless updates are on and a downloaded release checks out.
    const fixed = server.indexOf("freezeActiveMpwSource((await resolveStartupMpwSource(mpwUpdate)).source)", start);
    assert.ok(start >= 0 && fixed > start, "inside startServer");
    assert.ok(fixed < server.indexOf("createRuntimeContext(overrides)", start), "before the context is built");
    assert.ok(fixed < server.indexOf("buildApp(ctx)", start), "before any route is registered");
  });

  it("gives the plan hashes the version of the fixed payload, so a text of another MPW is not reused", async () => {
    const shippedWish = promptWishOf(scope, "image");
    const shippedHash = computeMpwInputHash(mpwStepParams(SPECS[0]), INPUTS);
    freezeActiveMpwSource(await otherBundle("hash"));
    assert.deepEqual(mpwStepParams(SPECS[0]).mpw, { version: OTHER_VERSION });
    assert.notEqual(computeMpwInputHash(mpwStepParams(SPECS[0]), INPUTS), shippedHash);
    assert.notEqual(promptWishOf(scope, "image"), shippedWish);
    assert.equal(promptWishOf(scope, "image"), hashCanonical({ text: sha256Text(chainStartText(scope, "image")), outputSize: "1024x1024",
      mpw: [{ engine: "codex", model: "gpt-6-luna" }], version: OTHER_VERSION }));
  });
});

describe("the consumers of the active source", () => {
  const result = (finalPrompt: string) => JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { status: "ready", finalPrompt } });
  const pluginDirOf = (plan: ClaudeEnhancementPlan) => plan.args[plan.args.indexOf("--plugin-dir") + 1];

  /** A stand-in for the user's Claude Code (never run): a file named after a supported version with a Mach-O header. */
  function withClaudeCli<T>(run: () => Promise<T>): Promise<T> {
    const cli = join(mkdtempSync(`${fresh("cli")}-`), "2.1.295");
    writeFileSync(cli, Buffer.from("cffaedfe00000000", "hex"), { mode: 0o700 });
    const saved = process.env.IMGGEN2_MPW_CLAUDE_CLI;
    process.env.IMGGEN2_MPW_CLAUDE_CLI = cli;
    return run().finally(() => { if (saved === undefined) delete process.env.IMGGEN2_MPW_CLAUDE_CLI; else process.env.IMGGEN2_MPW_CLAUDE_CLI = saved; });
  }

  it("the server loader reads the fixed payload, not the shipped one", async () => {
    assert.doesNotMatch(await loadInstalledMpwWritingPolicy(), /CANARY_MPWPOLICY/, "the shipped text carries no fixture marker");
    freezeActiveMpwSource(await otherBundle("loader"));
    assert.match(await loadInstalledMpwWritingPolicy(), /CANARY_MPWPOLICY/);
    assert.match(await loadInstalledMpwWritingPolicy(undefined, true), /CANARY_ROLES/);
    const native = await loadInstalledMpwPolicy();
    assert.match(native, /CANARY_MPWPOLICY/);
    assert.match(native, /Output exactly one JSON object/);
  });

  it("the Claude lane takes its plugin directory and expected version from the source the server loader reads", async () => {
    if (process.platform !== "darwin") return;
    await withClaudeCli(async () => {
      const source = await otherBundle("claude");
      freezeActiveMpwSource(source);
      const plans: ClaudeEnhancementPlan[] = [];
      const run = async (plan: ClaudeEnhancementPlan) => { plans.push(plan); return result("Claude final"); };

      // No source is named: both the direct and the lazily found engine (the one the server builds) read the active one.
      const direct = createInstalledClaudeEnhancer(run);
      assert.ok(direct, "a plugin.json of the fixed payload's version is accepted, though the pin in code names another");
      assert.notEqual(OTHER_VERSION, PINNED_MPW.version);
      assert.deepEqual(await direct.enhance({ input: "Input", model: "sonnet" }), { finalPrompt: "Claude final" });
      assert.deepEqual(await createLazyInstalledClaudeEnhancer(run).enhance({ input: "Input", model: "sonnet" }), { finalPrompt: "Claude final" });
      const pluginDir = realpathSync(join(source.root, "plugin"));
      assert.deepEqual(plans.map(pluginDirOf), [pluginDir, pluginDir]);
      assert.match(await loadInstalledMpwWritingPolicy(), /CANARY_MPWPOLICY/);

      // One edit to that payload stops both consumers: they verify the same bundle.
      writeFileSync(join(source.root, "plugin/skills/mpw/references/image/surface-contracts.md"), "edited after the payload was fixed");
      await assert.rejects(direct.enhance({ input: "Input", model: "sonnet" }), { code: "MPW_ASSET_UNAVAILABLE" });
      await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
      assert.equal(plans.length, 2, "no CLI run was started for the edited payload");
    });
  });

  it("a fixed source whose pin names another version than its files connects neither consumer", async () => {
    const source = await otherBundle("skewed");
    freezeActiveMpwSource({ root: source.root, pin: { ...source.pin, version: "97.0.2" } });
    await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
    if (process.platform !== "darwin") return;
    await withClaudeCli(async () => { assert.equal(createInstalledClaudeEnhancer(), undefined); });
  });

  it("a fixed source whose version is not major.minor.patch connects neither consumer", async () => {
    // Consistent in every other way (manifest, plugin.json, SKILL.md): only the form of the version keeps it out, of both.
    freezeActiveMpwSource(await writeMpwFixtureBundle(fresh("prerelease"), { version: "97.1.0-rc.1", reference: true }));
    await assert.rejects(loadInstalledMpwWritingPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
    await assert.rejects(loadInstalledMpwPolicy(), { code: "MPW_ASSET_UNAVAILABLE" });
    if (process.platform !== "darwin") return;
    await withClaudeCli(async () => { assert.equal(createInstalledClaudeEnhancer(), undefined); });
  });
});
