import type { AgentGenerationSettings } from "./agentTypes";

/**
 * The count chip beside the composer: "auto" lets the assistant read the count from the request, a number fixes it. It is
 * sent with the settings the server already has: the automatic strategy, or the fixed one with that many variants.
 */
export type AgentCountChoice = "auto" | number;

export const AGENT_COUNT_CHOICES: readonly AgentCountChoice[] = ["auto", 1, 2, 4];

type CountSettings = Pick<AgentGenerationSettings, "generationStrategy" | "variants">;

export function countChoiceOf(settings: CountSettings): AgentCountChoice {
  return settings.generationStrategy === "manual" ? Math.max(1, Math.trunc(settings.variants) || 1) : "auto";
}

/**
 * The chips to show. A conversation that fixed another count before the chips existed (3, 8) keeps that count as one more
 * chip: hiding it would send a count the user cannot see.
 */
export function countChoicesFor(settings: CountSettings): readonly AgentCountChoice[] {
  const current = countChoiceOf(settings);
  return AGENT_COUNT_CHOICES.includes(current) ? AGENT_COUNT_CHOICES : [...AGENT_COUNT_CHOICES, current];
}

export function settingsPatchForCount(choice: AgentCountChoice): Partial<AgentGenerationSettings> {
  return choice === "auto" ? { generationStrategy: "auto" } : { generationStrategy: "manual", variants: choice };
}
