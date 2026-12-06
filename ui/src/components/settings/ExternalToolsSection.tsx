import { useI18n } from "../../i18n";
import { agentMcpLabels } from "../../i18n/agentMcp";
import { AgentMcpRows } from "./AgentMcpRows";

/** The id the "외부 AI 도구" tab jumps to. The block is in the desktop shell only: it registers this app with tools installed on this computer. */
export const EXTERNAL_TOOLS_ID = "settings-external-tools";

/** Settings > External AI tools: lets the AI tools installed on this computer (Claude Code, Codex) call HeiTuz as a tool (MCP). */
export function ExternalToolsSection() {
  const { locale } = useI18n();
  const L = agentMcpLabels(locale);
  return (
    <section id={EXTERNAL_TOOLS_ID} className="settings-section" aria-labelledby={`${EXTERNAL_TOOLS_ID}-title`}>
      <header className="settings-section__header">
        <h3 id={`${EXTERNAL_TOOLS_ID}-title`}>{L.title}</h3>
      </header>
      <div className="settings-section__body">
        <AgentMcpRows />
      </div>
    </section>
  );
}
