import type { AgentTurn } from "./agentTypes";

/**
 * What one assistant run shows. Tool turns are how the run was carried out, so only a development build draws them. Whether
 * the run failed is read from the turns that are drawn: a tool call that failed and was retried behind the scenes must not
 * label the reply the user did get as an error. Whether it is still working is read from every turn, drawn or not: the reply
 * is not finished while a tool is still running for it.
 */
export type AgentRunGroupView = {
  toolTurns: AgentTurn[];
  assistantTurns: AgentTurn[];
  isStreaming: boolean;
  hasError: boolean;
};

function isVisibleAssistantTurn(turn: AgentTurn): boolean {
  return turn.role !== "tool" && (turn.text.trim().length > 0 || (turn.imageIds?.length ?? 0) > 0);
}

export function runGroupView(turns: readonly AgentTurn[], showToolTurns: boolean): AgentRunGroupView {
  const toolTurns = showToolTurns ? turns.filter((turn) => turn.role === "tool") : [];
  const assistantTurns = turns.filter(isVisibleAssistantTurn);
  return {
    toolTurns,
    assistantTurns,
    isStreaming: turns.some((turn) => turn.status === "streaming"),
    hasError: [...toolTurns, ...assistantTurns].some((turn) => turn.status === "error"),
  };
}
