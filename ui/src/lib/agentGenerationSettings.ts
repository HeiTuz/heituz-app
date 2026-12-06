import type { AgentGenerationSettings } from "../components/agent/agentTypes";
import { DEFAULT_IMAGE_MODEL } from "./imageModels";

/**
 * How many pictures a conversation may decide on by itself (server: agentPlanner.defaultMaxAutoVariants). The screen only
 * shows this; the server's own value is what a conversation gets, because the screen never sends it (see shownSettingsOf).
 */
export const DEFAULT_AGENT_MAX_AUTO_VARIANTS = 4;

export const DEFAULT_AGENT_GENERATION_SETTINGS: AgentGenerationSettings = {
  provider: "oauth",
  model: DEFAULT_IMAGE_MODEL,
  quality: "medium",
  size: "1024x1024",
  format: "png",
  moderation: "low",
  reasoningEffort: "none",
  webSearchEnabled: true,
  generationStrategy: "auto",
  variants: 1,
  maxAutoVariants: DEFAULT_AGENT_MAX_AUTO_VARIANTS,
  parallelism: 2,
};

export function withAgentGenerationDefaults(
  value: Partial<AgentGenerationSettings> | null | undefined,
): AgentGenerationSettings {
  return {
    ...DEFAULT_AGENT_GENERATION_SETTINGS,
    ...(value ?? {}),
  };
}

/**
 * What a conversation that does not exist yet starts with. The four settings the screen shows carry over from the last
 * conversation, so the account the user picked stays picked. Everything the screen has no control for starts from the
 * defaults, and so does the count: "4 pictures" was said about one request, not about every conversation after it.
 */
export function settingsForNewConversation(
  previous: Partial<AgentGenerationSettings> | null | undefined,
): AgentGenerationSettings {
  const last = withAgentGenerationDefaults(previous);
  return {
    ...DEFAULT_AGENT_GENERATION_SETTINGS,
    provider: last.provider,
    model: last.model,
    quality: last.quality,
    size: last.size,
    webSearchEnabled: last.webSearchEnabled,
  };
}

/** The settings this screen has a control for. Only these travel with a conversation's first save and with a request. */
const SHOWN_SETTINGS = ["provider", "model", "quality", "size", "webSearchEnabled", "generationStrategy", "variants"] as const;
export type AgentShownSettings = Pick<AgentGenerationSettings, (typeof SHOWN_SETTINGS)[number]>;

/**
 * What the screen sends of the settings. Everything it has no control for (the automatic maximum, the parallelism, the
 * format...) is left out, so the server's own defaults and what a conversation stored stay in force.
 */
export function shownSettingsOf(settings: AgentGenerationSettings): AgentShownSettings {
  return Object.fromEntries(SHOWN_SETTINGS.map((key) => [key, settings[key]])) as AgentShownSettings;
}
