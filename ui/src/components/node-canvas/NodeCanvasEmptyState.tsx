import { useI18n } from "../../i18n";
import { InfoTip } from "../controls/InfoTip";

export interface NodeCanvasEmptyStateProps {
  hasRecentGraph: boolean;
  onStartBlank(): void;
  onOpenTemplates(): void;
  onResumeRecent(): Promise<void>;
}

type ChoiceProps = {
  title: string;
  description: string;
  disabled?: boolean;
  onClick(): void;
};

function EmptyStateChoice({ title, description, disabled, onClick }: ChoiceProps) {
  return (
    <button
      type="button"
      className="node-empty-state__choice"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="node-empty-state__choice-title">{title}</span>
      <span className="node-empty-state__choice-description">{description}</span>
    </button>
  );
}

/** The first canvas decision; DOM order intentionally matches visual and tab order. */
export function NodeCanvasEmptyState({
  hasRecentGraph,
  onStartBlank,
  onOpenTemplates,
  onResumeRecent,
}: NodeCanvasEmptyStateProps) {
  const { t } = useI18n();
  return (
    <section className="node-empty-state" aria-labelledby="node-empty-state-title">
      <div className="node-empty-state__intro">
        <p className="node-empty-state__eyebrow">{t("nodeStudio.name")}</p>
        {/* The recent card carries its own "nothing to open" line, so the tip holds only the shared description. */}
        <h2 id="node-empty-state-title">{t("nodeStudio.empty.title")} <InfoTip label={t("nodeStudio.empty.title")}><p>{t("nodeStudio.empty.description")}</p></InfoTip></h2>
      </div>
      <div className="node-empty-state__choices">
        <EmptyStateChoice
          title={t("nodeStudio.empty.blankTitle")}
          description={t("nodeStudio.empty.blankDescription")}
          onClick={onStartBlank}
        />
        <EmptyStateChoice
          title={t("nodeStudio.empty.templateTitle")}
          description={t("nodeStudio.empty.templateDescription")}
          onClick={onOpenTemplates}
        />
        <EmptyStateChoice
          title={t("nodeStudio.empty.recentTitle")}
          description={t(hasRecentGraph ? "nodeStudio.empty.recentDescription" : "nodeStudio.empty.recentUnavailable")}
          disabled={!hasRecentGraph}
          onClick={() => void onResumeRecent()}
        />
      </div>
    </section>
  );
}
