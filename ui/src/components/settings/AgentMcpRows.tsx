import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { agentMcpLabels } from "../../i18n/agentMcp";
import { fetchApi } from "../../lib/api-core";
import type { AgentMcpState, AgentMcpStatus } from "../../../../lib/agentMcp";
import type { StatusNoteProps } from "../ui";
import { Button, StatusNote } from "../ui";
import { StatusChip } from "./StatusChip";

type Agents = readonly AgentMcpStatus[];

const STATE_TONE: Record<AgentMcpState | "checking", StatusNoteProps["tone"]> = {
  registered: "done", registered_elsewhere: "warning", not_registered: "info", cli_missing: "info", check_failed: "warning", checking: "progress",
};

/** Settings > External AI tools: registers this app's MCP server with Claude Code and Codex on the user's click only. */
export function AgentMcpRows() {
  const { locale, t } = useI18n();
  const L = agentMcpLabels(locale);
  const [agents, setAgents] = useState<Agents | null>(null);
  const [readState, setReadState] = useState<"loading" | "ready" | "error">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useCallback(async () => {
    setReadState("loading"); setAgents(null);
    const payload: { agents: Agents } | null = await fetchApi("/api/agents/mcp")
      .then((res) => res.ok ? res.json() : null).catch(() => null);
    setAgents(payload?.agents ?? null);
    setReadState(payload ? "ready" : "error");
  }, []);
  useEffect(() => { void read(); }, [read]);
  const change = async (cli: string, action: "connect" | "disconnect") => {
    setBusy(cli); setFailed(false);
    const res = await fetchApi(`/api/agents/${cli}/mcp/${action}`, { method: "POST" }).catch(() => null);
    if (!res?.ok) setFailed(true);
    await read();
    setBusy(null);
  };
  return (
    <article className="settings-row">
      <div className="settings-row__copy">
        <p>{L.hint}</p>
        <p className="desktop-settings__note">{L.codexNote}</p>
        {failed ? <StatusNote tone="error">{L.failed}</StatusNote> : null}
        {readState === "error" ? <StatusNote tone="error">{t("settings.agentMcpListFailed")}</StatusNote> : null}
      </div>
      <div className="settings-row__control">
        <ul className="agent-mcp" aria-label={t("cli.title")} aria-busy={readState === "loading"}>
          {(agents ?? [{ cli: "claude", state: readState === "error" ? "check_failed" : null }, { cli: "codex", state: readState === "error" ? "check_failed" : null }] as const).map((agent) => {
            const state = agent.state as AgentMcpState | null;
            const canConnect = state === "not_registered" || state === "registered_elsewhere";
            return (
              <li key={agent.cli} className="agent-mcp__row" data-agent={agent.cli} data-state={state ?? "checking"}>
                <span className="agent-mcp__name">{L.name[agent.cli]}</span>
                <StatusChip tone={STATE_TONE[state ?? "checking"]} label={state ? L.state[state] : L.state.checking} />
                {canConnect ? <Button variant="primary" size="md" disabled={busy !== null}
                  onClick={() => void change(agent.cli, "connect")}>{state === "registered_elsewhere" ? L.reconnect : L.connect}</Button> : null}
                {state === "registered" ? <Button variant="secondary" size="md" disabled={busy !== null}
                  onClick={() => void change(agent.cli, "disconnect")}>{L.disconnect}</Button> : null}
                {state === "check_failed" ? <Button variant="secondary" size="md" disabled={busy !== null || readState === "loading"} onClick={() => void read()}>{L.recheck}</Button> : null}
              </li>
            );
          })}
        </ul>
      </div>
    </article>
  );
}
