import { useEffect, useState } from "react";
import type { AgentLayoutMode } from "../components/agent/agentTypes";
import { resolveAgentLayout } from "../lib/agentLayout";

const windowWidth = (): number => (typeof window === "undefined" ? 1440 : window.innerWidth);

/** The layout follows the window width alone: the user has no layout switch to keep in step with it. */
export function useAgentWorkspaceLayout(): AgentLayoutMode {
  const [layout, setLayout] = useState<AgentLayoutMode>(() => resolveAgentLayout({ width: windowWidth() }));

  useEffect(() => {
    const update = () => setLayout(resolveAgentLayout({ width: windowWidth() }));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return layout;
}
