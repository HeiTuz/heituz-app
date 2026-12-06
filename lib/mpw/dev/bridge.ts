import { MpwService } from "../service.js";
import { createLocalCodexEnhancer, type EnhancementProcess } from "./local-codex.js";
import { createLocalClaudeEnhancer, type ClaudeEnhancementProcess } from "./local-claude.js";

// Developer API only. Normal server/desktop boot never imports this file.
// Paths are explicit; plugin instructions are used in place, never copied. The Claude host also names the version of the
// plugin at that path: there is no verified bundle here to take it from.
export function createDeveloperMpwService(hosts: {
  codex?: { cli: string; pluginRoot: string };
  claude?: { cli: string; pluginRoot: string; expectedVersion: string };
}, runners: { codex?: EnhancementProcess; claude?: ClaudeEnhancementProcess } = {}) {
  const codex = hosts.codex ? createLocalCodexEnhancer(hosts.codex, runners.codex) : undefined;
  const claude = hosts.claude ? createLocalClaudeEnhancer(hosts.claude, runners.claude) : undefined;
  return new MpwService({ ...(codex ? { codex } : {}), ...(claude ? { claude } : {}) });
}
