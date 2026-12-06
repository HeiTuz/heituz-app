import { REGISTRY, type CoreProviderId } from "./providers/registry.js";
import { resolveOptionControls, type LaneControls, type LaneControlSpec, type OptionControls } from "../shared/capability/controlTypes.js";
import { MAX_GENERATION_PROMPT_CHARS } from "./generationLimits.js";
import {
  API_IMAGE_TOOL_MODELS, API_IMAGE_25_QUALITIES, DEFAULT_IMAGE_QUALITY, VALID_IMAGE_QUALITIES, normalizeOAuthParams,
} from "./oauthNormalize.js";
import { SUPPORTED_GROK_ASPECTS } from "./grokSizeMapper.js";
import { FAL_RATIOS, FAL_TIERS } from "./fal/size.js";
import { KIE_ASPECT_RATIOS } from "./kie/schema.js";
import { KIE_RESOLUTIONS } from "./kie/options.js";
import { SUPPORTED_MINIMAX_RATIOS } from "./minimaxRatios.js";

// GPT quality vocabulary selectImageOptions keeps (lib/oauthNormalize.ts VALID_IMAGE_QUALITIES).
const GPT_QUALITIES = [...VALID_IMAGE_QUALITIES];
// Output formats selectImageOptions may pass through.
const FORMATS: string[] = ["png", "jpeg", "webp"];
// The prompt cap the request path enforces for every generation (lib/generationInputValidation.ts).
const PROMPT = MAX_GENERATION_PROMPT_CHARS;

/**
 * The controls every model on a lane takes today, in one place. Values mirror the current
 * request path (parity-tested); they become the lane baseline the registry's per-model
 * `controls` may restate. `mask` says how an edit mask reaches the model: the OAuth lane
 * passes one more input image (`guide`, or the render form's `mask`
 * field when `imageLane.maskField` is `native`); the API lane always sends it as a guide image
 * (lib/providers/adapters/openaiOperations.ts editViaResponses, and routes/edit.ts counts it as an input slot).
 */
export function laneControlTable(
  oauthMaskField: "guide" | "native" = "guide",
  options: { readonly grokPlanner?: boolean } = {},
): Record<CoreProviderId, LaneControls> {
  // OAuth: quality pick from GPT_QUALITIES, mask rides as one more guide image, GPT-specific
  // options fold into `advanced` (lib/oauthNormalize.ts, lib/responsesImageAdapter.ts).
  const oauth: LaneControlSpec = {
    ratios: null,
    tiers: null,
    qualities: GPT_QUALITIES,
    seed: false,
    formats: FORMATS,
    mask: oauthMaskField,
    promptMaxChars: PROMPT,
    advanced: ["moderation", "reasoningEffort", "webSearchEnabled"],
  };
  // API: same controls as OAuth but the mask is always a guide image; API image tool models widen the quality list
  // (lib/oauthNormalize.ts).
  const api: LaneControls = {
    base: { ...oauth, mask: "guide", advanced: [...oauth.advanced, "imageToolModel"] },
    byRenderer: Object.fromEntries(
      API_IMAGE_TOOL_MODELS.map((model) => [model, { qualities: [...API_IMAGE_25_QUALITIES] }]),
    ),
  };
  // Grok (account + api): ratio + tier pick from grokSizeMapper, quality list the lane keeps, web search toggle; no format or
  // seed option (lib/grokSizeMapper.ts). Both lanes keep the low/medium/high pick in the request path: a saved value is what
  // the node plans, and the account node's own default (medium, the best xAI takes) is written into the node when it is made
  // (ui/src/lib/imageModels.ts newNodeImageQuality), so no node's saved quality is rewritten by this table.
  const grok: LaneControlSpec = {
    // "auto" leaves the ratio to Grok (grok:auto:<tier> and a bare "auto" both pass the mapper).
    ratios: ["auto", ...SUPPORTED_GROK_ASPECTS],
    tiers: ["1k", "1.5k", "2k"],
    qualities: [...GPT_QUALITIES],
    seed: false,
    formats: null,
    mask: "none",
    promptMaxChars: PROMPT,
    // The web search toggle only means something while the image planner runs: the search is a step inside the planner
    // (lib/grokImagePlanner.ts), so with the planner off (grokProvider.planner, the default) the control is hidden. The lane's
    // `fields` (the registry) still list webSearchEnabled, so a saved value is still carried and still part of the plan hash;
    // it is ignored, not removed.
    advanced: options.grokPlanner === true ? ["webSearchEnabled"] : [],
  };
  // agy/gemini-api/minimax/comfy: size or nothing; no quality, format, seed, or mask option. Gemini reads a pixel size and maps
  // it to a ratio itself (lib/providers/adapters/geminiOperations.ts), so it has no ratio pick.
  const minimal: LaneControlSpec = {
    ratios: null,
    tiers: null,
    qualities: null,
    seed: false,
    formats: null,
    mask: "none",
    promptMaxChars: PROMPT,
    advanced: [],
  };
  // atlascloud: GPT-style quality + format pick, no ratio tiers (its size contract is unverified).
  const atlascloud: LaneControlSpec = {
    ...minimal,
    qualities: GPT_QUALITIES,
    formats: FORMATS,
  };
  // nai: size only; seed is the one option the request accepts (lib/naiOptions.ts).
  const nai: LaneControlSpec = {
    ...minimal,
    seed: true,
  };
  // kie: ratio + resolution from the KIE form; prompt cap is KIE's own 20k (lib/kie/schema.ts).
  const kie: LaneControlSpec = {
    ...minimal,
    ratios: [...KIE_ASPECT_RATIOS],
    tiers: [...KIE_RESOLUTIONS],
    promptMaxChars: 20_000,
  };
  // fal: ratio + tier picker, GPT quality list, format pass-through (lib/fal/size.ts, selectImageOptions).
  const fal: LaneControlSpec = {
    ...minimal,
    ratios: [...FAL_RATIOS],
    tiers: [...FAL_TIERS],
    qualities: GPT_QUALITIES,
    formats: FORMATS,
  };
  return {
    oauth: { base: oauth },
    api,
    grok: { base: grok },
    "grok-api": { base: grok },
    agy: { base: minimal },
    "gemini-api": { base: minimal },
    // MiniMax takes its ratio strings as they are, and maps a pixel size to the closest one (lib/minimaxImageAdapter.ts).
    minimax: { base: { ...minimal, ratios: [...SUPPORTED_MINIMAX_RATIOS] } },
    comfy: { base: minimal },
    atlascloud: { base: atlascloud },
    nai: { base: nai },
    kie: { base: kie },
    fal: { base: fal },
  };
}

let defaultTable: Record<CoreProviderId, LaneControls> | undefined;

/**
 * The option controls a (lane, model, renderer) really has: the lane's values with the registry row's restatement laid over
 * them. The request filter (`selectImageOptions`), the node step's quality check (`normalizeStepQuality`) and the renderer's
 * option controls all read this, so what a control shows, what a request keeps and what the step accepts cannot drift apart.
 * null: the lane is unknown, or it lists no such image model (ComfyUI workflows are named at run time, so any name is accepted).
 * `renderer` matters only where the lane has renderer-specific values (the API lane's image tool models).
 */
export function effectiveImageControls(provider: unknown, model: string | undefined, renderer?: unknown): OptionControls | null {
  const lane = REGISTRY.find((entry) => entry.id === provider);
  if (!lane) return null;
  const row = lane.models.find((entry) => entry.kind === "image" && entry.id === model);
  if (!row && lane.id !== "comfy") return null;
  defaultTable ??= laneControlTable();
  const override = (row as { controls?: Parameters<typeof resolveOptionControls>[1] } | undefined)?.controls;
  return resolveOptionControls(defaultTable[lane.id], override, typeof renderer === "string" ? renderer : null);
}

/**
 * The quality a node step carries. A lane that takes a quality option reads its list from the model's spec (a model whose
 * spec says `qualities: null` takes none, so every request carries the default); a lane with no quality option keeps the
 * generic rule (`normalizeOAuthParams`) as before.
 */
export function normalizeStepQuality(
  input: { provider?: string | undefined; model?: string | undefined; quality?: string | undefined; imageToolModel?: unknown },
): ReturnType<typeof normalizeOAuthParams> {
  const lane = REGISTRY.find((entry) => entry.id === input.provider);
  const takesQuality = (lane?.imageOptions?.fields as readonly string[] | undefined)?.includes("quality") === true;
  const spec = takesQuality ? effectiveImageControls(input.provider, input.model, input.imageToolModel) : null;
  if (!spec) return normalizeOAuthParams(input);
  if (spec.qualities === null) return { quality: DEFAULT_IMAGE_QUALITY, warnings: [] };
  const requested = typeof input.quality === "string" ? input.quality : DEFAULT_IMAGE_QUALITY;
  if (spec.qualities.includes(requested)) return { quality: requested, warnings: [] };
  // Same warning normalizeOAuthParams gives for a quality outside its list.
  return { quality: DEFAULT_IMAGE_QUALITY, warnings: [{ code: "QUALITY_DEFAULTED", field: "quality", normalizedTo: DEFAULT_IMAGE_QUALITY, reason: "invalid-quality" }] };
}
