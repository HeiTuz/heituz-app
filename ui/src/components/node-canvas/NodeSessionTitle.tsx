import { Panel } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { activeSessionTitleOf } from "../../lib/nodeSessionTitle";

/**
 * The name of the workflow being edited, at the top centre of the canvas. Nothing shows while the session has no name yet (the list
 * has not answered, or the title is blank); a long name is cut to one line and the whole name stays in the tooltip.
 */
export function NodeSessionTitle() {
  const { t } = useI18n();
  const sessions = useAppStore((state) => state.sessions);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const title = activeSessionTitleOf(sessions, activeSessionId);
  if (!title) return null;
  return (
    <Panel position="top-center" className="node-session-title nodrag" aria-label={t("nodeStudio.sessionTitle.aria", { name: title })}>
      <span className="node-session-title__name" title={title}>{title}</span>
    </Panel>
  );
}
