import type { MpwEngineName, PinnedLane, PlanInput, StepEstimate } from "../../../shared/index.js";
import { activeMpwSource } from "../../mpw/active.js";
import type { MpwTarget, MpwVariation } from "../../mpw/target.js";
import { DEFAULT_CLAUDE_MPW_MODEL } from "../../mpw/installed-claude.js";
import { imggen2MpwDefaultModel } from "../../mpw/imggen2-enhancer.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { hashCanonical } from "../hash.js";

/**
 * The prompt-writing step (`mpw.enhance`) as the engine sees it: what identifies it (so the same input is never asked
 * twice), which lane it is billed on, and what it costs.
 *
 * The step's hash covers everything that decides the text: the input text, every reference image (and the role it was given),
 * the engine and model, the size the text is told to deliver, and the version of the MPW payload this process works with
 * (`activeMpwSource().pin.version`, the same source the policy is read from): another MPW changes the hash, so a text
 * written under another version is not reused.
 */

export const MPW_STEP_TYPE = "mpw.enhance";
export const MPW_STEP_TYPE_VERSION = 1;
export const MPW_LANE_PREFIX = "mpw:";

/** A reference image given to the prompt step, by what the step is told about it. */
export interface MpwReferenceDescriptor {
  readonly role: string;
  readonly name?: string | undefined;
  readonly notes?: string | undefined;
}

export function mpwStepParams(spec: {
  engine: MpwEngineName; model: string; outputSize: string | undefined; references: readonly MpwReferenceDescriptor[];
  target?: MpwTarget | undefined; variation?: MpwVariation | undefined;
}): Record<string, unknown> {
  return {
    engine: spec.engine, model: spec.model, outputSize: spec.outputSize ?? null,
    ...(spec.target ? { target: { provider: spec.target.provider, model: spec.target.model, promptMaxChars: spec.target.promptMaxChars, selfExpansion: spec.target.selfExpansion } } : {}),
    ...(spec.variation ? { variation: spec.variation } : {}),
    references: spec.references.map((reference) => ({ role: reference.role, name: reference.name ?? null, notes: reference.notes ?? null })),
    mpw: { version: activeMpwSource().pin.version },
  };
}

const bindable = ({ port, index, type, sha256, pendingFrom }: PlanInput) => ({ port, index, type, sha256, pendingFrom });

export function computeMpwInputHash(params: Record<string, unknown>, inputs: readonly PlanInput[]): string {
  return hashCanonical({ nodeType: MPW_STEP_TYPE, typeVersion: MPW_STEP_TYPE_VERSION, params, inputs: inputs.map(bindable) });
}

export function computeMpwRequestHash(params: Record<string, unknown>, inputs: readonly PlanInput[], lane: PinnedLane): string {
  return hashCanonical({ lane: { provider: lane.provider, model: lane.model, renderer: lane.renderer }, params, inputs: inputs.map(bindable) });
}

/**
 * Prompt writing runs on the user's own account (Codex, Claude Code, Grok): the same kind of cost as a subscription image,
 * with no reconcile (a lost answer cannot be asked for again) and no provider-side cancel. The server path that bills credits
 * comes with P6 and gets its own lane kind.
 */
export function pinMpwLane(engine: MpwEngineName, model: string): PinnedLane {
  return { provider: `${MPW_LANE_PREFIX}${engine}`, model, renderer: null, billing: "subscription", supportsReconcile: false, supportsCancel: false };
}

/** A text call is listed in the plan and never counted into the spend cap (that is images and credits). */
export const MPW_ESTIMATE: StepEstimate = { unit: "text", amount: 1, source: "mpw-subscription-text-call" };

/**
 * The model a prompt step is asked for: the one named, else the engine's default - the same rule the MPW route applies when
 * the app sends none. A host that supplies its own MPW service (tests) names no default.
 */
export function resolveMpwModel(ctx: RuntimeContext, engine: MpwEngineName, model: string): string {
  if (model) return model;
  if (engine === "claude") return DEFAULT_CLAUDE_MPW_MODEL;
  return ctx.mpwService ? "" : imggen2MpwDefaultModel(ctx, engine);
}
