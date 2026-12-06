import type {
  CoreProviderManifest as CoreProviderManifestShape,
  CoreProviderManifestBase,
  KeyProviderId,
} from "./types.js";

const EDIT = { generate: true, edit: true, mask: false, streaming: false } as const;
// OAuth/API image models edit, mask, and stream. Masks are real on the active
// path: routes/edit.ts excludes only grok/agy/grok-api/gemini-api/atlascloud/
// minimax from masking and then calls editViaResponses, whose options accept
// `mask` (lib/responsesImageAdapter.ts). The legacy editViaOAuth path in
// lib/oauthProxy/multimodeGenerators.ts rejects masks unconditionally, but no
// route reaches it, so it does not describe current behavior.
const RESPONSES = { generate: true, edit: true, mask: true, streaming: true } as const;
// GPT OAuth on the Codex backend (lib/oauthImages.ts): a GPT-6 model plans, the Images API
// (gpt-image-2) renders. Edits and mask guidance work. `streaming` stays false here: partial frames are opt-in
// (`imageLane.partialImages`, plan S9), and lib/providers/surfaceSupport.ts reports the lane as streaming while that switch is on.
const OAUTH_IMAGES = { generate: true, edit: true, mask: true, streaming: false } as const;
const GENERATE_ONLY = { generate: true, edit: false, mask: false, streaming: false } as const;
// Sunburst takes the 13-ratio KIE Sunburst form (lib/kie/schema.ts); the plain gpt-image-2
// model restates nothing and follows the lane.
const KIE_SUNBURST_CONTROLS = {
  ratios: ["auto", "1:1", "3:2", "2:3", "16:9", "9:16", "4:3", "3:4", "21:9", "27:16", "16:27", "9:8", "8:9"],
} as const;

export const REGISTRY = [
  {
    id: "oauth",
    imageOptions: { source: "app-contract", fields: ["quality", "size", "format", "moderation", "reasoningEffort", "webSearchEnabled"], size: "unverified-output" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "openai",
    credentials: [{
      kind: "oauth-proxy",
      // ./config.ts accepts the legacy OAUTH_PORT alias too.
      envVars: ["IMGGEN2_OAUTH_PROXY_PORT", "OAUTH_PORT"],
      configKey: "oauth",
    }],
    models: [
      { id: "gpt-6.2-sol", kind: "image", supports: OAUTH_IMAGES },
      { id: "gpt-6.1-terra", kind: "image", supports: OAUTH_IMAGES },
      { id: "gpt-6.1-sol", kind: "image", supports: OAUTH_IMAGES },
      { id: "gpt-6-luna", aliases: ["luna"], kind: "image", supports: OAUTH_IMAGES },
      { id: "gpt-6-sol", aliases: ["sol"], kind: "image", supports: OAUTH_IMAGES },
      { id: "gpt-6-astra", aliases: ["astra"], kind: "image", supports: OAUTH_IMAGES },
    ],
    referenceLimits: {},
    elementTaxonomy: "gpt",
    limits: { timeoutMs: 400_000 },
    errorPrefix: null,
  },
  {
    id: "api",
    imageOptions: { source: "app-contract", fields: ["quality", "size", "format", "moderation", "reasoningEffort", "webSearchEnabled", "imageToolModel"], size: "unverified-output" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "openai",
    credentials: [{
      kind: "api-key",
      keyVocabulary: "openai",
      envVars: ["OPENAI_API_KEY"],
      keyPrefix: "sk-",
      validateUrl: "https://api.openai.com/v1/models",
      configKey: "apiKey",
    }],
    models: [
      { id: "gpt-5.5", kind: "image", supports: RESPONSES },
      { id: "gpt-5.4", kind: "image", supports: RESPONSES },
      { id: "gpt-5.4-mini", kind: "image", supports: RESPONSES },
      { id: "gpt-5.6-sol", kind: "image", supports: RESPONSES },
      { id: "gpt-5.6-terra", kind: "image", supports: RESPONSES },
      { id: "gpt-5.6-luna", kind: "image", supports: RESPONSES },
      { id: "gpt-6-astra", kind: "image", supports: RESPONSES },
      { id: "gpt-6.2-sol", kind: "image", supports: RESPONSES },
    ],
    referenceLimits: {},
    elementTaxonomy: "gpt",
    limits: { timeoutMs: 400_000 },
    errorPrefix: null,
  },
  {
    id: "grok",
    imageOptions: { source: "app-contract", fields: ["size", "quality", "webSearchEnabled"], size: "ratio-mapped" },
    surfaces: ["generate", "edit", "multimode", "node", "video"],
    vendor: "xai",
    credentials: [{ kind: "oauth", authFile: "grok-auth.json" }],
    models: [
      { id: "grok-imagine-image-2.0", kind: "image", supports: EDIT },
      { id: "grok-imagine-image", kind: "image", supports: EDIT },
      { id: "grok-imagine-video", kind: "video", supports: EDIT },
      { id: "grok-imagine-video-1.5", aliases: ["grok-imagine-video-1.5-preview", "grok-imagine-video-1.5-2026-05-30"], kind: "video", supports: EDIT },
    ],
    // image/edit 5: measured on grok-imagine-image-2.0 through the oauth proxy on
    // 2026-09-08 (6 -> 400 "This model supports at most 5 input image(s)"), and xAI's
    // release notes say editing "now accepts up to 5 source images per request (was 3)".
    // video 14: see MAX_REF2V_REFERENCES in lib/imageModels.ts.
    referenceLimits: { image: 5, edit: 5, video: 14 },
    elementTaxonomy: "grok",
    limits: { timeoutMs: 300_000 },
    errorPrefix: "GROK_",
  },
  {
    id: "grok-api",
    imageOptions: { source: "app-contract", fields: ["size", "quality", "webSearchEnabled"], size: "ratio-mapped" },
    surfaces: ["generate", "edit", "multimode", "node", "video"],
    vendor: "xai",
    credentials: [{
      kind: "api-key",
      keyVocabulary: "xai",
      envVars: ["XAI_API_KEY"],
      keyPrefix: "xai-",
      validateUrl: "https://api.x.ai/v1/models",
      configKey: "xaiApiKey",
    }],
    models: [
      { id: "grok-imagine-image-2.0", kind: "image", supports: EDIT },
      { id: "grok-imagine-image", kind: "image", supports: EDIT },
      { id: "grok-imagine-video", kind: "video", supports: EDIT },
      { id: "grok-imagine-video-1.5", aliases: ["grok-imagine-video-1.5-preview", "grok-imagine-video-1.5-2026-05-30"], kind: "video", supports: EDIT },
    ],
    // Same upstream as the grok lane, reached with a direct key instead of the proxy, so
    // the caps are taken to match. The 5 was measured on the proxy path only; if an edit
    // fails at 4-5 images with a direct key, this assumption is the place to look.
    referenceLimits: { image: 5, edit: 5, video: 14 },
    elementTaxonomy: "grok",
    limits: { timeoutMs: 300_000 },
    errorPrefix: "GROK_",
  },
  {
    id: "agy",
    imageOptions: { source: "app-contract", fields: [], size: "fixed" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "google",
    credentials: [{ kind: "local-cli", envVars: ["IMGGEN2_AGY_BIN"], optionalApiKeyEnv: "GEMINI_API_KEY" }],
    models: [
      { id: "nano-banana-2", kind: "image", supports: EDIT },
      { id: "nano-banana-pro", kind: "image", supports: EDIT },
    ],
    referenceLimits: { image: 3, edit: 3 },
    elementTaxonomy: "gpt",
    limits: { timeoutMs: 360_000 },
    errorPrefix: "AGY_",
  },
  {
    id: "gemini-api",
    imageOptions: { source: "app-contract", fields: ["size"], size: "ratio-mapped" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "google",
    credentials: [
      {
        kind: "api-key",
        keyVocabulary: "gemini",
        envVars: ["GEMINI_API_KEY"],
        keyPrefix: "AI",
        validateUrl: "https://generativelanguage.googleapis.com/v1beta/models",
        configKey: "geminiApiKey",
      },
      { kind: "service-account", envVars: ["VERTEX_SERVICE_ACCOUNT_JSON"], configKey: "vertexServiceAccountJson" },
    ],
    models: [
      { id: "nano-banana-2", kind: "image", supports: EDIT },
      { id: "nano-banana-pro", kind: "image", supports: EDIT },
    ],
    referenceLimits: { image: 3, edit: 3 },
    elementTaxonomy: "gemini",
    limits: { timeoutMs: 120_000 },
    errorPrefix: "GEMINI_API_",
  },
  {
    id: "atlascloud",
    imageOptions: { source: "app-contract", fields: ["size", "quality", "format"], size: "unverified-output" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "atlascloud",
    credentials: [{
      kind: "api-key",
      keyVocabulary: "atlascloud",
      envVars: ["ATLASCLOUD_API_KEY"],
      keyPrefix: "apikey-",
      validateUrl: "https://api.atlascloud.ai/api/v1/models",
      configKey: "atlasCloudApiKey",
    }],
    models: [
      { id: "openai/gpt-image-2/text-to-image", kind: "image", supports: EDIT },
      { id: "openai/gpt-image-2/edit", kind: "image", supports: EDIT },
    ],
    referenceLimits: { image: 10, edit: 10 },
    elementTaxonomy: "gpt",
    limits: { timeoutMs: 180_000 },
    errorPrefix: "ATLASCLOUD_",
  },
  {
    id: "minimax",
    imageOptions: { source: "app-contract", fields: ["size"], size: "ratio-mapped" },
    surfaces: ["generate", "edit", "multimode", "node"],
    vendor: "minimax",
    credentials: [{
      kind: "api-key",
      keyVocabulary: "minimax",
      envVars: ["MINIMAX_API_KEY"],
      validateUrl: "https://api.minimax.io/v1/models",
      // routes/keys.ts resolves the global or CN host per workspace region.
      validateUrlIsFallback: true,
      configKey: "minimaxApiKey",
    }],
    models: [
      { id: "image-01", kind: "image", supports: EDIT },
      { id: "image-01-live", kind: "image", supports: EDIT },
    ],
    referenceLimits: { image: 1, edit: 1 },
    elementTaxonomy: "gpt",
    limits: { timeoutMs: 120_000, maxInputBytes: 50 * 1024 * 1024 },
    errorPrefix: "MINIMAX_",
  },
  {
    id: "nai",
    imageOptions: { source: "app-contract", fields: ["size"], size: "unverified-output" },
    surfaces: ["generate", "multimode", "node"],
    vendor: "novelai",
    credentials: [{
      kind: "api-key",
      keyVocabulary: "nai",
      envVars: ["NOVELAI_API_KEY"],
      // No keyPrefix by design: NovelAI accepts both a persistent API token and
      // a session JWT and publishes no prefix for either, so a format rule here
      // would reject valid tokens.
      // Account endpoints now live on the IMAGE host. api.novelai.net answers
      // every /user/* call with 400 "Please refresh NovelAI.net. If using a
      // third-party tool, update to the image URL." (verified live 2026-08-25);
      // validating there would reject every valid token. This host returns 200
      // for a good token and 401 for a bad one.
      validateUrl: "https://image.novelai.net/user/data",
      configKey: "naiApiKey",
    }],
    models: [
      // Generation support does not imply reference editing or masks.
      { id: "nai-diffusion-5-full", aliases: ["nai-v5-full"], kind: "image", supports: GENERATE_ONLY },
      { id: "nai-diffusion-5-curated", aliases: ["nai-v5-curated"], kind: "image", supports: GENERATE_ONLY },
      { id: "nai-diffusion-4-5-full", aliases: ["nai-v45-full"], kind: "image", supports: GENERATE_ONLY },
      { id: "nai-diffusion-4-5-curated", aliases: ["nai-v45-curated"], kind: "image", supports: GENERATE_ONLY },
    ],
    // Empty because the lane accepts no reference input at all; the routes
    // refuse it with NAI_REF_UNSUPPORTED rather than dropping it silently.
    referenceLimits: {},
    elementTaxonomy: "gpt",
    // Diffusion at V5 resolutions is slower than a hosted REST image call, so
    // this sits above MiniMax's 120s while staying well under Comfy's local-GPU
    // ceiling.
    limits: { timeoutMs: 180_000, maxInputBytes: 50 * 1024 * 1024 },
    errorPrefix: "NAI_",
  },
  {
    id: "comfy",
    imageOptions: { source: "app-contract", fields: [], size: "workflow" },
    surfaces: ["generate", "edit", "video"],
    vendor: "comfy",
    credentials: [{
      kind: "local-http",
      envVars: ["IMGGEN2_COMFY_URL"],
      configKey: "comfy",
    }],
    // Empty BY CONSTRUCTION, not by omission. A comfy "model" is a workflow the
    // user registered at runtime, so no compile-time list can be correct — see
    // catalogAccess below. deriveModelsFrom() returns an empty Set for [] rather
    // than throwing (lib/providers/deriveCore.ts), so the derive layer already
    // tolerates this; the lane builder in routes/models.ts supplies the real list.
    models: [],
    catalogAccess: "runtime",
    // A defensive request-level cap, not a workflow property: how many
    // references a given graph accepts is decided by its LoadImage bindings.
    referenceLimits: { image: 4, edit: 4 },
    elementTaxonomy: null,
    // Local GPUs are slower than hosted APIs and the job may sit in ComfyUI's
    // own queue first. Grok video carries the same 30-minute ceiling for the
    // same reason (config.ts:353).
    limits: { timeoutMs: 1_800_000 },
    errorPrefix: "COMFY_",
  },
  {
    id: "kie",
    imageOptions: { source: "app-contract", fields: ["size"], size: "ratio-mapped" },
    // Existing node batches use the same one-image text-to-image task contract.
    surfaces: ["generate", "node"], vendor: "kie", credentials: [],
    models: [{ id: "gpt-image-2-text-to-image", kind: "image", supports: GENERATE_ONLY },
      { id: "gpt-image-2-5-sunburst-text-to-image", kind: "image", supports: GENERATE_ONLY, controls: KIE_SUNBURST_CONTROLS }],
    referenceLimits: {}, elementTaxonomy: null,
    limits: { timeoutMs: 400_000 }, errorPrefix: "KIE_",
  },
  {
    // fal's queue API. The ids are the app's catalog ids; which fal endpoint serves each one is
    // lib/fal/models.ts, server side only. The picker is a ratio and a tier, so the size contract is ratio-mapped.
    id: "fal",
    imageOptions: { source: "app-contract", fields: ["size", "quality", "format"], size: "ratio-mapped" },
    // Forms and graph nodes both run as node steps. The classic routes would have to re-run the pipeline to resume, so they stay out.
    surfaces: ["node"], vendor: "fal", credentials: [],
    models: [
      // The one model KIE serves (fal is retired). The controls are KIE's table (lib/cloud/kieTask.ts): the 8 ratios, the 1K/1.5K/2K tiers,
      // png, and the cloud job's 10 references; the picker must not offer what the request is refused for.
      { id: "seedream-5-5", kind: "image", supports: EDIT,
        controls: { ratios: ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"], tiers: ["1K", "1.5K", "2K"], qualities: null, formats: ["png"],
          seed: false, mask: "none", referenceLimits: { image: 10, edit: 10 } } }],
    // Read only for a model that declares none of its own (a stored, retired fal model id); Seedream 5.5 declares its limit above.
    referenceLimits: { image: 14, edit: 14 }, elementTaxonomy: null,
    limits: { timeoutMs: 600_000 }, errorPrefix: "FAL_",
  },
] as const satisfies readonly CoreProviderManifestBase[];

export type CoreProviderId = (typeof REGISTRY)[number]["id"];
export type CoreProviderManifest = CoreProviderManifestShape<CoreProviderId>;

function assertUniqueProviderIds(): void {
  const ids = REGISTRY.map((provider) => provider.id);
  if (new Set(ids).size !== ids.length) throw new Error("CORE_PROVIDER_ID_DUPLICATE");
}

assertUniqueProviderIds();

export function listProviders(): CoreProviderManifest[] {
  return REGISTRY.map((provider) => provider as CoreProviderManifest);
}

export function getProvider(id: CoreProviderId): CoreProviderManifest {
  const provider = REGISTRY.find((entry) => entry.id === id);
  if (!provider) throw new Error(`CORE_PROVIDER_UNKNOWN:${id}`);
  return provider as CoreProviderManifest;
}

export function byKeyVocabulary(id: KeyProviderId): CoreProviderManifest[] {
  return listProviders().filter((provider) => provider.credentials.some(
    (credential) => credential.kind === "api-key" && credential.keyVocabulary === id,
  ));
}
