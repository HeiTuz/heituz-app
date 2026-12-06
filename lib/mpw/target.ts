// What the prompt writer is told about the image model its text is written for, and how widely it may vary the staging.
// Pure (no node:, no registry import) so the renderer can use it too; the server fills the prompt cap from the model's controls.

export type MpwSelfExpansion = "none" | "optional" | "always";

export interface MpwTarget {
  readonly provider: string;
  readonly model: string;
  readonly promptMaxChars: number | null;
  readonly selfExpansion: MpwSelfExpansion;
}

export type MpwSpread = "subtle" | "moderate" | "wide";
export const MPW_SPREADS: readonly MpwSpread[] = ["subtle", "moderate", "wide"];

export interface MpwVariation {
  readonly index: number;
  readonly count: number;
  readonly spread: MpwSpread;
}

export const MPW_FINAL_MAX_CHARS = 4000;

const invalid = (): Error => Object.assign(new Error("대상 모델 또는 연출 설정을 확인하세요. 생성은 실행되지 않았습니다."), { code: "MPW_INVALID_TARGET" });
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;

/**
 * Models that rewrite the prompt themselves. Seedream has no switch for it; Wan can be told to skip it
 * (`enable_prompt_expansion: false`). Anything not listed expands nothing.
 */
export function mpwSelfExpansion(model: string | undefined): MpwSelfExpansion {
  if (!model) return "none";
  if (model.startsWith("seedream")) return "always";
  if (model.startsWith("wan")) return "optional";
  return "none";
}

/** The provider field to send so a model's own expansion does not rewrite the MPW text a second time (only where the model has a switch). */
export function mpwProviderExpansionOff(target: Pick<MpwTarget, "selfExpansion" | "model">): Record<string, unknown> {
  return target.selfExpansion === "optional" && target.model.startsWith("wan") ? { enable_prompt_expansion: false } : {};
}

/**
 * Whether a node that has no explicit MPW choice starts with prompt writing on. An explicit connection or a saved choice is never
 * overridden by this: it is only the default for a new node.
 */
export function mpwDefaultOn(model: string | undefined): boolean {
  return mpwSelfExpansion(model) === "none";
}

export function resolveMpwTarget(provider: unknown, model: unknown, promptMaxChars: number | null = null): MpwTarget | undefined {
  if (typeof provider !== "string" || typeof model !== "string" || !ID.test(provider) || !ID.test(model)) return undefined;
  return { provider, model, promptMaxChars: promptMaxChars !== null && Number.isInteger(promptMaxChars) && promptMaxChars > 0 ? promptMaxChars : null,
    selfExpansion: mpwSelfExpansion(model) };
}

/** The wire form: ids only. The server decides the cap and the expansion, so a client cannot widen them. */
export function parseMpwTargetIds(raw: unknown): { provider: string; model: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const { provider, model, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length || typeof provider !== "string" || typeof model !== "string" || !ID.test(provider) || !ID.test(model)) throw invalid();
  return { provider, model };
}

export function parseMpwVariation(raw: unknown): MpwVariation | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const { index, count, spread, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length || !Number.isInteger(index) || !Number.isInteger(count) || (count as number) < 1 || (count as number) > 64
    || (index as number) < 1 || (index as number) > (count as number) || !MPW_SPREADS.includes(spread as MpwSpread)) throw invalid();
  return { index: index as number, count: count as number, spread: spread as MpwSpread };
}

export function mpwSpreadOf(raw: unknown): MpwSpread | undefined {
  const spread = raw && typeof raw === "object" ? (raw as { spread?: unknown }).spread : undefined;
  return MPW_SPREADS.includes(spread as MpwSpread) ? (spread as MpwSpread) : undefined;
}

export interface MpwDirection {
  readonly goal: string;
  readonly keep: string;
  readonly target?: { readonly model: string; readonly maxChars: number; readonly selfExpansion: MpwSelfExpansion; readonly note?: string };
  readonly variation?: { readonly index: number; readonly count: number; readonly spread: MpwSpread; readonly rule: string };
}

const GOAL = "Strengthen how the request is expressed: concrete subject, material, composition and light wording that the request already implies, in the vocabulary the target model reads best.";
const KEEP = "Keep the original intent, every stated element, exact rendered text, quantity and ratio. With references, keep identity, outfit, logo and printed text exactly as supplied. Do not add a scene, pose, prop or lighting the request does not state.";
const KEEP_WITH_VARIATION = `${KEEP} The only exception is the staging the variation rule below allows: framing, camera angle, pose, setting and light where the request leaves them open.`;
const SPREAD_TEXT: Record<MpwSpread, string> = { subtle: "small differences", moderate: "clearly different", wide: "strongly different" };

function expansionNote(expansion: MpwSelfExpansion): string | undefined {
  if (expansion === "always") return "The target model rewrites every prompt itself and this cannot be turned off. Stay faithful and compact; add no speculative detail that its rewrite could amplify.";
  if (expansion === "optional") return "The target model can rewrite prompts itself; the app turns that off for this run. Write the full expression here.";
  return undefined;
}

export function buildMpwDirection(target: MpwTarget | undefined, variation: MpwVariation | undefined): MpwDirection | undefined {
  if (!target && !variation) return undefined;
  const note = target ? expansionNote(target.selfExpansion) : undefined;
  const maxChars = target ? Math.min(MPW_FINAL_MAX_CHARS, target.promptMaxChars ?? MPW_FINAL_MAX_CHARS) : MPW_FINAL_MAX_CHARS;
  return { goal: GOAL, keep: variation ? KEEP_WITH_VARIATION : KEEP,
    ...(target ? { target: { model: target.model, maxChars, selfExpansion: target.selfExpansion, ...(note ? { note } : {}) } } : {}),
    ...(variation ? { variation: { ...variation, rule: `Prompt ${variation.index} of ${variation.count}. The user allows ${SPREAD_TEXT[variation.spread]} staging between the prompts: vary framing, camera angle, pose, setting and light only where the request leaves them open. Identity, outfit, logo, printed text and every stated element stay identical across the prompts.` } } : {}) };
}

export function mpwFinalLimit(target: MpwTarget | undefined): number {
  return Math.min(MPW_FINAL_MAX_CHARS, target?.promptMaxChars ?? MPW_FINAL_MAX_CHARS);
}
