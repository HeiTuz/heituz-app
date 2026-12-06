import { useMemo } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { libraryItemOf } from "./agentWorkspaceState";
import type { AgentImageHandle } from "./agentTypes";

/** The library's own record of a result of the conversation (it knows more than the conversation keeps): what the dictionary's actions run on. */
export function useAgentResultItem(image: AgentImageHandle): GenerateItem {
  const history = useAppStore((state) => state.history);
  return useMemo(() => libraryItemOf(image, history), [image, history]);
}
