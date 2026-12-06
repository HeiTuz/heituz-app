import type { AgentSlashCommand } from "./agentTypes.js";
import { config } from "../config.js";
import { readAgentSlashSyntax } from "./agentSlashSyntax.js";

const MAX_AGENT_VARIANT_COUNT = Math.max(1, Math.trunc(Number(config.limits.maxGeneratedImages) || 24));
const MAX_AGENT_PARALLELISM = Math.max(1, Math.trunc(Number(config.limits.maxParallel) || 24));

export function parseAgentSlashCommand(input: string): AgentSlashCommand | null {
  const syntax = readAgentSlashSyntax(input);
  if (!syntax) return null;
  const { value, ...command } = syntax;
  if (value == null) return command;
  const max = command.name === "parallelism" ? MAX_AGENT_PARALLELISM : MAX_AGENT_VARIANT_COUNT;
  return { ...command, value: Math.min(max, value) };
}

export function formatAgentSlashHelp(): string {
  return [
    "Available Agent commands:",
    "/question <topic> - ask a planning question without generating images.",
    `/variants <1-${MAX_AGENT_VARIANT_COUNT}> <prompt> - force that many image variants.`,
    `/generate <1-${MAX_AGENT_VARIANT_COUNT}> <prompt> - generate a bounded fanout from one request.`,
    `/parallelism <1-${MAX_AGENT_PARALLELISM}> <prompt> - cap concurrent tool calls for this turn.`,
  ].join("\n");
}

export function formatAgentQuestionReply(prompt: string): string {
  const topic = prompt.trim();
  if (!topic) {
    return "What would you like to clarify before generating images?";
  }
  return topic;
}
