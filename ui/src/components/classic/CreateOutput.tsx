import type { RefObject } from "react";
import type { PresetFeedItemView } from "../../../../shared/preset/feedTypes";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { createText } from "../../i18n/uiCreate";
import { openPresets } from "../../lib/navigate";
import { runLeaveGuarded } from "../../lib/leaveGuard";
import { dismissEndedRun } from "../../store/storeFormRun";
import { requestPromptFocus } from "../../store/promptFocus";
import { Canvas } from "../Canvas";
import { HistoryStrip } from "../HistoryStrip";
import { RunStepsBar } from "../form/RunStepsBar";
import { HomeStylePresets } from "../home/HomeStylePresets";
import { Button, EmptyState, Segmented } from "../ui";
import { RecentResultCard, useRecentResult } from "./RecentResultCard";

export type CreateView = "results" | "presets";

interface CreateOutputProps {
  readonly view: CreateView;
  readonly onView: (view: CreateView) => void;
  readonly hasResult: boolean;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly onOpenStyle: (preset: PresetFeedItemView) => void;
}

/**
 * What the stage shows while there is no result on the screen: the way back to the newest one, or what to do first. The presets follow either.
 * On a phone the bar under the stage is the one main button ("write the prompt"), so the empty state does not draw a second one; on a computer the
 * form is beside the stage, and the same words here are a quiet second way to its prompt, never a second main button.
 */
function EmptyStage() {
  const { locale } = useI18n();
  const phone = useIsMobile();
  const recent = useRecentResult();
  if (recent) return <RecentResultCard item={recent} />;
  return <EmptyState className="create-empty" title={createText(locale, "emptyTitle")} description={createText(locale, "emptyBody")}
    actions={phone ? undefined : <Button variant="secondary" size="md" onClick={requestPromptFocus}>{createText(locale, "emptyAction")}</Button>} />;
}

/** The result side of the screen: the steps of the run, the switch between the result and the presets, the stage, and the strip of recent results. */
export function CreateOutput({ view, onView, hasResult, stageRef, onOpenStyle }: CreateOutputProps) {
  const { t } = useI18n();
  return (
    <div className="create-workspace__output">
      <RunStepsBar onDismiss={dismissEndedRun} />
      <div className="create-workspace__views">
        <Segmented<CreateView> title={t("createWorkspace.output")} value={view} onChange={next => void runLeaveGuarded(() => onView(next))} items={[
          { value: "results", label: t("createWorkspace.results") },
          { value: "presets", label: t("home.studio.presetsTitle") },
        ]} />
      </div>
      <div ref={stageRef} className="create-workspace__stage" role="region" aria-label={t("createWorkspace.results")} tabIndex={-1}>
        {view === "results" && hasResult ? <Canvas /> : <>
          {view === "results" ? <EmptyStage /> : null}
          <HomeStylePresets onOpen={onOpenStyle} onMore={() => void runLeaveGuarded(openPresets)} />
        </>}
      </div>
      <HistoryStrip createScreen />
    </div>
  );
}
