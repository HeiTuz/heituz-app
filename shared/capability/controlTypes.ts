/**
 * Per-model control spec. A lane states the controls
 * every model on it takes; a registry model row may restate any of them in `controls`. A key the model leaves out follows the
 * lane; a key it sets to null says the model does not take that control at all, whatever the lane does.
 *
 * Only values a client may see live here. Which fal endpoint serves a model, how a payload is shaped, and what it costs stay
 * in lib/fal/* and lib/credits/*, server side.
 *
 * This file has no zod and no node import: the renderer takes it by value (tests/shared-boundary.test.ts). The zod schema of
 * the same shape is `controls.ts`, which re-exports everything here.
 */

/** How an edit mask reaches the model. `guide`: one more input image; `native`: the provider's own mask field; `marked-image`: the source image with the area drawn on it. */
export const MASK_MODES = ["none", "native", "guide", "marked-image"] as const;
export type MaskMode = (typeof MASK_MODES)[number];

/** The spec a model has once the lane's values and its own restatement are laid over each other. */
export interface ModelControlSpec {
  /**
   * Aspect ratios a user picks from. null: no ratio pick; a size, when the lane takes one, is a pixel value read under its size
   * contract. Ratios and tiers are two pick lists, not a promise that every pair works: a lane may refuse some pairs
   * (lib/kie/schema.ts kieModelCombinationSupported) and that check stays with the lane until the spec carries pair rules.
   */
  ratios: string[] | null;
  /** Resolution tiers next to the ratio. null: no tier pick. */
  tiers: string[] | null;
  /** Quality values the request keeps. null: the model takes no quality option. */
  qualities: string[] | null;
  /** Whether a request may carry a seed. */
  seed: boolean;
  /** Output formats the request keeps. null: the model takes no format option. */
  formats: string[] | null;
  mask: MaskMode;
  /** Reference inputs per mode, the app's own cap already applied. Same numbers as the capability's `referenceLimits`. */
  referenceLimits: { image: number; edit: number; video: number };
  /** Longest prompt the request path accepts, in characters. null: no limit of its own. */
  promptMaxChars: number | null;
  /** Model-specific options shown folded away (`moderation`, `reasoningEffort`, ...), in display order. */
  advanced: string[];
}

/** What a lane says for every model on it; `referenceLimits` comes from the capability builder, not from here. */
export type LaneControlSpec = Omit<ModelControlSpec, "referenceLimits">;

/** The part of a spec that decides which request options are kept: everything but the reference limits. */
export type OptionControls = LaneControlSpec;

/** A model's restatement. Omitted key: the lane's value. null (where the spec allows it): explicitly not taken. */
export interface ModelControlOverride {
  readonly ratios?: readonly string[] | null;
  readonly tiers?: readonly string[] | null;
  readonly qualities?: readonly string[] | null;
  readonly seed?: boolean;
  readonly formats?: readonly string[] | null;
  readonly mask?: MaskMode;
  /** The provider's own reference limit for this model; the app's cap still lowers it. */
  readonly referenceLimits?: { readonly image?: number; readonly edit?: number };
  /** Only lowers the lane's cap (the app-wide prompt check still runs); null keeps the lane's. */
  readonly promptMaxChars?: number | null;
  readonly advanced?: readonly string[];
  /** What changes with the renderer for this model; wins over both the lane's renderer values and the model's own. */
  readonly byRenderer?: Readonly<Record<string, Omit<ModelControlOverride, "byRenderer" | "referenceLimits">>>;
}

/** A lane's controls, plus what changes with the renderer that draws the pixels (the API lane's image tool models). */
export interface LaneControls {
  readonly base: LaneControlSpec;
  readonly byRenderer?: Readonly<Record<string, Partial<LaneControlSpec>>>;
}

const LANE_KEYS = ["ratios", "tiers", "qualities", "seed", "formats", "mask", "promptMaxChars", "advanced"] as const;

const copy = <T>(value: T): T => (Array.isArray(value) ? ([...value] as T) : value);

/** The lane's spec for one renderer (null or unknown renderer: the base). */
export function laneControlsFor(lane: LaneControls, renderer: string | null | undefined): LaneControlSpec {
  const forRenderer = renderer ? lane.byRenderer?.[renderer] : undefined;
  return { ...lane.base, ...(forRenderer ?? {}) };
}

function lowerCap(lane: number | null, own: number | null): number | null {
  if (own === null) return lane;
  return lane === null ? own : Math.min(lane, own);
}

/**
 * The option controls a model really has. Precedence, last wins: the lane, the lane's renderer values, the model, the model's
 * renderer values. A prompt cap can only go down. This is the one function the request filter on the server, the option
 * controls in the renderer and the node step's input check all read, so they cannot disagree about what a model takes.
 */
export function resolveOptionControls(
  lane: LaneControls,
  override: ModelControlOverride | undefined,
  renderer: string | null | undefined,
): OptionControls {
  const laneSpec = laneControlsFor(lane, renderer);
  const out: Record<string, unknown> = {};
  const layers = [override, renderer ? override?.byRenderer?.[renderer] : undefined];
  for (const key of LANE_KEYS) {
    let value: unknown = laneSpec[key];
    for (const layer of layers) {
      if (layer === undefined || !Object.hasOwn(layer, key) || layer[key] === undefined) continue;
      value = key === "promptMaxChars" ? lowerCap(laneSpec.promptMaxChars, layer.promptMaxChars ?? null) : layer[key];
    }
    out[key] = copy(value);
  }
  return out as unknown as OptionControls;
}

/**
 * The spec a model really has: its option controls plus the reference limits. `referenceLimits` is passed in already worked
 * out (the capability builder owns that rule), so the two numbers can never disagree.
 */
export function resolveModelControls(
  lane: LaneControls,
  override: ModelControlOverride | undefined,
  renderer: string | null | undefined,
  referenceLimits: ModelControlSpec["referenceLimits"],
): ModelControlSpec {
  return { ...resolveOptionControls(lane, override, renderer), referenceLimits: { ...referenceLimits } };
}

/** Problems with a model's restatement, as `key: reason` strings; empty when it is sound. */
export function controlOverrideIssues(override: ModelControlOverride): string[] {
  const issues: string[] = [];
  for (const [renderer, layer] of Object.entries(override.byRenderer ?? {})) {
    for (const issue of controlOverrideIssues(layer)) issues.push(`byRenderer.${renderer}.${issue}`);
  }
  for (const key of ["ratios", "tiers", "qualities", "formats"] as const) {
    const list = override[key];
    if (list === undefined || list === null) continue;
    if (list.length === 0) issues.push(`${key}: empty list (use null for "not taken")`);
    if (new Set(list).size !== list.length) issues.push(`${key}: duplicate values`);
  }
  if (override.advanced && new Set(override.advanced).size !== override.advanced.length) issues.push("advanced: duplicate values");
  if (override.mask !== undefined && !(MASK_MODES as readonly string[]).includes(override.mask)) issues.push("mask: unknown mode");
  if (override.promptMaxChars !== undefined && override.promptMaxChars !== null
    && !(Number.isInteger(override.promptMaxChars) && override.promptMaxChars > 0)) issues.push("promptMaxChars: not a positive integer");
  for (const mode of ["image", "edit"] as const) {
    const value = override.referenceLimits?.[mode];
    if (value !== undefined && !(Number.isInteger(value) && value >= 0)) issues.push(`referenceLimits.${mode}: not a non-negative integer`);
  }
  return issues;
}

/** The values a request names, checked against a spec. Absent values are not checked. */
export interface ControlValues {
  readonly quality?: string | undefined;
  readonly format?: string | undefined;
  readonly ratio?: string | undefined;
  readonly tier?: string | undefined;
  readonly seed?: number | undefined;
  readonly promptLength?: number | undefined;
}

/** Names of the values the spec does not take; empty when every named value fits. */
export function controlValueIssues(spec: ModelControlSpec | OptionControls, value: ControlValues): Array<keyof ControlValues> {
  const issues: Array<keyof ControlValues> = [];
  const outside = (list: readonly string[] | null, picked: string | undefined) => picked !== undefined && !(list ?? []).includes(picked);
  if (outside(spec.qualities, value.quality)) issues.push("quality");
  if (outside(spec.formats, value.format)) issues.push("format");
  if (outside(spec.ratios, value.ratio)) issues.push("ratio");
  if (outside(spec.tiers, value.tier)) issues.push("tier");
  if (value.seed !== undefined && !spec.seed) issues.push("seed");
  if (value.promptLength !== undefined && spec.promptMaxChars !== null && value.promptLength > spec.promptMaxChars) issues.push("promptLength");
  return issues;
}
