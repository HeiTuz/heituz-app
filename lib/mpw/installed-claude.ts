import { realpathSync } from "node:fs";
import { join } from "node:path";
import { createLocalClaudeEnhancer, type ClaudeEnhancementProcess } from "./local-claude.js";
import { claudeAccountReady } from "./claude-readiness.js";
import { findClaudeCli } from "./claude-cli.js";
import { activeMpwSource } from "./active.js";
import { MpwBundleError, verifyMpwBundle, type MpwBundleSource } from "./bundle.js";
import { MpwError, type PromptEnhancer } from "./service.js";
import { explicitCliPath, userSearchPath } from "../userCli/index.js";

export const DEFAULT_CLAUDE_MPW_MODEL = "sonnet";
// Aliases advertised by the installed official Claude CLI --help.
export const CLAUDE_MPW_MODELS = ["sonnet", "opus", "fable"] as const;

// Only a native Claude Code installation (macOS or Linux) the user made is selected (findClaudeCli: their own PATH, never a copy
// this app ships). No credentials or auth status are touched here; on Linux findClaudeCli may ask the CLI its version.
// The MPW plugin handed to that CLI is the payload this process works with (lib/mpw/active.ts: the one shipped in
// resources/mpw, or with updates on a downloaded release), verified against its pin before every run. The plugin directory
// and the version the CLI check expects come from that one source, so the Claude lane and the server loader cannot use
// different MPWs. The Claude installation's own plugin cache is never read.
// The CLI is handed the directory by its real path while verification walks from `source.root`. Before every run the two
// must still be one directory: with a link swapped in between, the tree that verifies and the tree the CLI reads would differ.
export function createInstalledClaudeEnhancer(run?: ClaudeEnhancementProcess, source: MpwBundleSource = activeMpwSource()): PromptEnhancer | undefined {
  try {
    const found = findClaudeCli();
    if (!found) return undefined;
    const cli = realpathSync(found);
    const pluginRoot = realpathSync(join(source.root, "plugin"));
    const verify = async (): Promise<void> => {
      if (realpathSync(join(source.root, "plugin")) !== pluginRoot) throw new MpwBundleError("plugin directory is no longer the one handed to the CLI");
      await verifyMpwBundle(source);
    };
    const enhancer = createLocalClaudeEnhancer({ cli, pluginRoot, expectedVersion: source.pin.version, verify }, run);
    return enhancer ? { ...enhancer, isReady: () => claudeAccountReady(cli) } : undefined;
  } catch { return undefined; }
}

/**
 * The same engine, found when it is first needed. A packaged app started from the Dock does not see the user's shell PATH until
 * it has asked the login shell, and the service is built long before anyone opens MPW: so this one looks again on every call
 * (the cheap search first, the login shell only when that finds nothing) and reports "not connected" while there is no CLI.
 */
export function createLazyInstalledClaudeEnhancer(run?: ClaudeEnhancementProcess, source?: MpwBundleSource): PromptEnhancer {
  let built: { cli: string; enhancer: PromptEnhancer | undefined } | null = null;
  const resolve = async (): Promise<PromptEnhancer | undefined> => {
    let cli = findClaudeCli();
    if (!cli && !explicitCliPath("claude")) { await userSearchPath(); cli = findClaudeCli(); }
    if (!cli) return undefined;
    if (built?.cli !== cli) built = { cli, enhancer: createInstalledClaudeEnhancer(run, source) };
    return built.enhancer;
  };
  return {
    supportsReferences: true,
    async isReady() { return (await (await resolve())?.isReady?.()) ?? false; },
    async enhance(input) {
      const enhancer = await resolve();
      if (!enhancer) throw new MpwError("MPW_DISCONNECTED", "Claude Code를 찾을 수 없습니다. 생성은 실행되지 않았습니다.");
      return enhancer.enhance(input);
    },
  };
}
