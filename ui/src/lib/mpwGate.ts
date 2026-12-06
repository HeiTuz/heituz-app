import type { MpwEngine } from "../../../lib/mpw/service";

/**
 * Whether the MPW step can run on the account the user chose. MPW runs only on a connected account: a run with MPW switched on
 * and no usable account is stopped, never carried on without MPW behind the user's back (decision 6). The two ways out are
 * connecting an account and (once the credit plans exist) running MPW on credits.
 */
export interface MpwGateInput {
  readonly enabled: boolean;
  readonly engine: MpwEngine;
  readonly models: Readonly<Record<MpwEngine, string>>;
  readonly modelOptions: Readonly<Record<MpwEngine, readonly string[]>>;
  readonly connected: Readonly<Record<MpwEngine, boolean>>;
  /** False until the server has answered once: nothing is said about the connection before that. */
  readonly statusKnown: boolean;
}

/** The chosen engine is connected and the chosen model is one it serves. */
export function mpwEngineReady(input: MpwGateInput): boolean {
  return input.connected[input.engine] && input.modelOptions[input.engine].includes(input.models[input.engine]);
}

/** MPW can be switched on only while the engine is ready; switching it off is always possible. */
export function mpwToggleLocked(input: MpwGateInput): boolean {
  return !input.enabled && !mpwEngineReady(input);
}

/**
 * Why a run is stopped, or null when it is not: the chosen account is not connected, or it is connected but the saved model is not
 * one it serves (connecting again does not help there, choosing another model does).
 */
export type MpwBlockReason = "disconnected" | "model";
export function mpwBlockReason(input: MpwGateInput): MpwBlockReason | null {
  if (!input.enabled || !input.statusKnown || mpwEngineReady(input)) return null;
  return input.connected[input.engine] ? "model" : "disconnected";
}

/** MPW is on and the account is known not to be usable: generation does not start and no plan is asked for. */
export function mpwRunBlocked(input: MpwGateInput): boolean {
  return mpwBlockReason(input) !== null;
}

/** The MPW setting a run carries in its own values (the form's bindings, or a record of an earlier run). */
export interface MpwRunSetting {
  readonly mpwEnabled?: unknown;
  readonly mpwEngine?: unknown;
  readonly mpwModel?: unknown;
}

/**
 * The same judgement for a run whose values are already fixed (the form's run, "edit and run again", "generate anew", the form held
 * against a request in doubt): what counts is the MPW setting the values carry, not the switch on screen, so a run edited from an
 * older result is judged on the engine and model it carries. Every way of sending a template run asks this one function.
 */
export function mpwBlockReasonOfRun(setting: MpwRunSetting, input: MpwGateInput): MpwBlockReason | null {
  if (setting.mpwEnabled !== true) return null;
  const asked = setting.mpwEngine;
  const engine: MpwEngine = asked === "codex" || asked === "claude" || asked === "grok" ? asked : input.engine;
  const models = { ...input.models, [engine]: typeof setting.mpwModel === "string" ? setting.mpwModel : input.models[engine] };
  return mpwBlockReason({ ...input, enabled: true, engine, models });
}
