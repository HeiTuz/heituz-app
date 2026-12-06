import type { AgentSlashCommandName } from "./agentTypes.js";

// The spelling of the typed commands (/variants 8 ...), apart from the limits the server applies to their numbers. The
// app's screen reads a request with this too, before sending it, so it has no dependency on the server's configuration.

const COMMAND_ALIASES: Record<string, AgentSlashCommandName> = {
  ask: "question",
  q: "question",
  question: "question",
  help: "help",
  h: "help",
  variants: "variants",
  variant: "variants",
  v: "variants",
  n: "variants",
  generate: "generate",
  gen: "generate",
  g: "generate",
  parallel: "parallelism",
  parallelism: "parallelism",
  p: "parallelism",
};

const COUNT_COMMANDS: readonly AgentSlashCommandName[] = ["variants", "generate", "parallelism"];

export type AgentSlashSyntax = {
  name: AgentSlashCommandName;
  rawName: string;
  raw: string;
  /** The request that follows the command and its number. */
  prompt: string;
  /** The number typed after a counting command, as typed: at least 1, no upper limit applied. */
  value?: number;
};

/** Null for anything that is not one of the commands: an unknown "/word" is an ordinary request. */
export function readAgentSlashSyntax(input: string): AgentSlashSyntax | null {
  const raw = input.trim();
  if (!raw.startsWith("/")) return null;

  const match = /^\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(raw);
  const captured = match?.[1];
  if (!match || !captured) return null;
  const rawName = captured.toLowerCase();
  const name = COMMAND_ALIASES[rawName];
  if (!name) return null;

  const rest = (match[2] ?? "").trim();
  const counted = COUNT_COMMANDS.includes(name) ? /^(\d+)(?:\s+([\s\S]*))?$/.exec(rest) : null;
  if (!counted) return { name, rawName, raw, prompt: rest };
  return { name, rawName, raw, prompt: (counted[2] ?? "").trim(), value: Math.max(1, Number(counted[1])) };
}
