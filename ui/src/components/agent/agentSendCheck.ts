import { AMBIGUOUS_MULTI_VARIANTS, inferRequestedVariantCount } from "../../../../lib/agentPromptIntent.ts";
import { readAgentSlashSyntax } from "../../../../lib/agentSlashSyntax.ts";
import { isVideoIntent } from "../../../../lib/agentVideoIntent.ts";
import { shownSettingsOf, type AgentShownSettings } from "../../lib/agentGenerationSettings";
import type { AgentGenerationSettings } from "./agentTypes";

/**
 * What has to be asked before a request is sent. Many pictures and a video cost far more than one picture, so the user
 * confirms them first. The screen reads the request with the same rules the server falls back on when its planner is
 * unavailable; the planner can still read a request differently, and the server's own plan preview replaces this guess later.
 */
export type AgentSendCheck =
  | { kind: "none" }
  | { kind: "many"; count: number }
  | { kind: "video" }
  /** A video needs the Grok account, and it is not connected: nothing is sent, the way to connect is offered. */
  | { kind: "videoAccount" };

/** From this many pictures on, the request is confirmed first. */
export const CONFIRM_FROM_COUNT = 5;

type CountSettings = Pick<AgentGenerationSettings, "generationStrategy" | "variants">;

export type AgentRequestOptions = AgentShownSettings & { maxAutoVariants?: number };

/**
 * The settings one request is read with. A fixed count turns the server's planner off for the request, and without the
 * planner every sentence becomes pictures. A sentence that ends as a question is therefore sent the automatic way, where
 * the planner answers it. (A stopgap: fixing the count while the planner still reads the sentence is a server change.)
 */
export function requestSettingsOf<T extends CountSettings>(text: string, settings: T): T {
  if (settings.generationStrategy !== "manual" || !/[?？]\s*$/u.test(text.trim())) return settings;
  return { ...settings, generationStrategy: "auto" };
}

/**
 * How many pictures the sentence asks for, before any maximum is applied: the fixed count, or what the sentence says.
 * Asking about the number that was asked for, not the number left after the maximum, is what lets the user agree to more.
 */
export function requestedCountOf(text: string, settings: CountSettings): number {
  if (settings.generationStrategy === "manual") return Math.max(1, Math.trunc(settings.variants) || 1);
  return Math.max(1, inferRequestedVariantCount(text).count);
}

export function sendCheckFor(text: string, settings: CountSettings, videoAccountMissing: boolean): AgentSendCheck {
  // A typed command is read the way the server reads it. Anything else that starts with "/" is an ordinary request.
  const command = readAgentSlashSyntax(text);
  if (command?.name === "question" || command?.name === "help") return { kind: "none" };
  const request = command ? command.prompt : text;
  if (isVideoIntent(request)) return { kind: videoAccountMissing ? "videoAccount" : "video" };
  const count = command?.name === "variants" || command?.name === "generate"
    ? command.value ?? AMBIGUOUS_MULTI_VARIANTS
    : requestedCountOf(request, settings);
  return count >= CONFIRM_FROM_COUNT ? { kind: "many", count } : { kind: "none" };
}

/**
 * What goes with a request that passed its check. Many pictures the user agreed to are allowed for this one request: the
 * conversation's automatic maximum (4 for a new one) would otherwise cut them down without a word.
 */
export function requestOptionsOf(settings: AgentGenerationSettings, check: AgentSendCheck): AgentRequestOptions {
  const shown = shownSettingsOf(settings);
  return check.kind === "many" && settings.generationStrategy === "auto" ? { ...shown, maxAutoVariants: check.count } : shown;
}
