import { useEffect, useMemo } from "react";
import { Panel } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { formBannerOf, isFormWorkflowSession } from "../../lib/basicImageCanvas";
import { quietHolds, type FormBannerQuiet } from "../../lib/formBannerQuiet";
import { openFormFromGraph } from "../../store/openFormFromGraph";
import { useAppStore } from "../../store/useAppStore";

/**
 * On a canvas that is still the create form's workflow: it says so and offers the way back to the form. For a session that
 * was opened from the form and has since been changed, it says the form can no longer take it (text, not a tooltip).
 * The canvas a built-in template just opened (`quiet`) shows no "same" notice until the user edits it or leaves the session:
 * announcing that it is the form's own workflow before they do anything only asks a question they did not raise.
 * Placement (styles/node-canvas-extras.css): below the batch bar at the right on a wide canvas, at the foot of the canvas on a
 * narrow one, where the toolbar and the element tray fill the top.
 */
export function FormGraphBanner({ quiet = null, onQuietEnd }: { quiet?: FormBannerQuiet | null; onQuietEnd?(): void }) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes);
  const edges = useAppStore((state) => state.graphEdges);
  const sessionId = useAppStore((state) => state.activeSessionId);
  const banner = useMemo(() => formBannerOf({ nodes, edges }, isFormWorkflowSession(sessionId)), [nodes, edges, sessionId]);
  const holds = quietHolds(quiet, sessionId, { nodes, edges });
  // The quiet ends for good at the first edit or session change: undoing the edit or coming back does not hide the notice again.
  useEffect(() => { if (quiet && !holds) onQuietEnd?.(); }, [holds, onQuietEnd, quiet]);
  if (!banner || (banner === "same" && holds)) return null;
  return <Panel position="top-right" className="form-graph-banner">
    <p role="status">
      <span>{banner === "same" ? t("formBanner.same") : t("formBanner.changed")}</span>
      {banner === "same" ? <button type="button" onClick={() => openFormFromGraph()}>{t("formBanner.openForm")}</button> : null}
    </p>
  </Panel>;
}
