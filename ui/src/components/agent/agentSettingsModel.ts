import type { GrokStatus } from "../../hooks/useGrokStatus";
import { ACCOUNT_LABEL, type AccountId } from "../../lib/accountConnection";
import { AGENT_LLM_MODEL_OPTIONS, type AgentLlmModelOption } from "../../lib/agentModelOptions";
import { laneConnectionOf, subscriptionConnectionOf } from "../../lib/subscriptionConnection";
import type { OAuthStatus } from "../../types";
import type { AgentGenerationSettings } from "./agentTypes";

/**
 * The settings popover's decisions, apart from its markup: which account a conversation uses and whether it is connected,
 * which models belong to that account, and which ratios it offers.
 */
export type AgentAccount = AccountId;

export const AGENT_ACCOUNTS: readonly AgentAccount[] = ["chatgpt", "grok"];

/** Product names: the same in every language. */
export const ACCOUNT_NAME = ACCOUNT_LABEL;

/** The provider lane an account's requests run on. */
const ACCOUNT_PROVIDER: Readonly<Record<AgentAccount, AgentLlmModelOption["provider"]>> = { chatgpt: "oauth", grok: "grok" };

/** Grok models use the Grok account; every other lane a conversation can carry is shown as ChatGPT. */
export function agentAccountOf(provider: AgentGenerationSettings["provider"] | undefined): AgentAccount {
  return provider === "grok" ? "grok" : "chatgpt";
}

/**
 * Whether the conversation's own account is known to be gone: its lane's answer first (so a connected Grok does not cover for a
 * missing ChatGPT), and the whole connection's when that lane has no verdict. Only a clear "no account" counts: a lane the server
 * has not answered for says nothing, so a connected user never sees the composer lock while the server is busy.
 */
export function agentAccountMissing(
  provider: AgentGenerationSettings["provider"] | undefined,
  oauth: OAuthStatus | null,
  grok: GrokStatus | null,
): boolean {
  const lane = laneConnectionOf(ACCOUNT_PROVIDER[agentAccountOf(provider)], oauth, grok);
  if (lane === "disconnected") return true;
  return lane === "unknown" && subscriptionConnectionOf(oauth, grok).state === "disconnected";
}

/** Video always runs on the Grok account, whichever account the conversation plans with. */
export function videoAccountMissing(oauth: OAuthStatus | null, grok: GrokStatus | null): boolean {
  return laneConnectionOf("grok", oauth, grok) === "disconnected";
}

export function agentModelsOf(account: AgentAccount): readonly AgentLlmModelOption[] {
  return AGENT_LLM_MODEL_OPTIONS.filter((option) => option.provider === ACCOUNT_PROVIDER[account]);
}

/** Picking an account picks its first model; picking the account already in use changes nothing. */
export function accountPatch(account: AgentAccount, settings: Pick<AgentGenerationSettings, "provider">): Partial<AgentGenerationSettings> {
  if (agentAccountOf(settings.provider) === account) return {};
  const model = agentModelsOf(account)[0];
  return model ? { provider: model.provider, model: model.value } : {};
}

/** A model belongs to one account, so picking it also moves the conversation to that account's lane. */
export function modelPatch(value: string): Partial<AgentGenerationSettings> {
  const option = AGENT_LLM_MODEL_OPTIONS.find((item) => item.value === value);
  return option ? { provider: option.provider, model: option.value } : {};
}

/** Grok searches the web by itself, so the switch has nothing to turn off there. */
export function webSearchLocked(settings: Pick<AgentGenerationSettings, "provider">): boolean {
  return agentAccountOf(settings.provider) === "grok";
}

export function webSearchOn(settings: Pick<AgentGenerationSettings, "provider" | "webSearchEnabled">): boolean {
  return webSearchLocked(settings) || settings.webSearchEnabled;
}

export type AgentRatioItem = { value: string; label: string };

/** The ratios offered, as the pixel size the server is sent. */
const RATIO_SIZES: readonly AgentRatioItem[] = [
  { value: "1024x1024", label: "1:1" },
  { value: "1536x1024", label: "3:2" },
  { value: "1024x1536", label: "2:3" },
  { value: "1024x1280", label: "4:5" },
];

/**
 * The ratio list for a conversation. A size stored before the list existed (2048x2048) stays selectable under its own
 * numbers, so opening the settings never changes what the conversation sends.
 */
export function ratioItemsFor(size: string): readonly AgentRatioItem[] {
  if (RATIO_SIZES.some((item) => item.value === size)) return RATIO_SIZES;
  return [...RATIO_SIZES, { value: size, label: size.replace("x", "×") }];
}
