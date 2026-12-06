import type { PromptCuratedSource } from "../../lib/api";
import { withSelection } from "./candidateTransitions";
import { Button, TextInput } from "../ui";

type T = (key: string, vars?: Record<string, string | number>) => string;

type SourceListProps = {
  t: T;
  curatedSources: PromptCuratedSource[];
  selectedSourceIds: Set<string>;
  setSelectedSourceIds: (update: (prev: Set<string>) => Set<string>) => void;
  curatedBusy: boolean;
  refreshSource: (sourceId: string) => Promise<void>;
};

function CuratedSourceList({ t, curatedSources, selectedSourceIds, setSelectedSourceIds, curatedBusy, refreshSource }: SourceListProps) {
  return (
    <>
      <div className="prompt-import-dialog__section-title">
        <strong>{t("promptLibrary.curatedSources")}</strong>
        <span>{t("promptLibrary.curatedSourcesHint")}</span>
      </div>
      <div className="prompt-import-dialog__source-list">
        {curatedSources.filter((source) => source.trustTier !== "manual-review").map((source) => (
          <label key={source.id} className="prompt-import-dialog__source">
            <input
              type="checkbox"
              checked={selectedSourceIds.has(source.id)}
              onChange={(event) => setSelectedSourceIds((prev) => withSelection(prev, source.id, event.target.checked))}
            />
            <span>
              <strong>{source.displayName}</strong>
              <small>{source.licenseSpdx} · {source.trustTier}</small>
            </span>
            <Button size="sm" onClick={() => void refreshSource(source.id)} disabled={curatedBusy}>
              {t("promptLibrary.refreshSource")}
            </Button>
          </label>
        ))}
      </div>
    </>
  );
}

type PanelProps = SourceListProps & {
  showSourceList: boolean;
  curatedQuery: string;
  setCuratedQuery: (value: string) => void;
  curatedWarnings: string[];
  searchCurated: () => Promise<void>;
};

/** The curated sources: the list to tick (hidden once results are showing), the search over the ticked ones, and its warnings. */
export function PromptImportCuratedPanel({ showSourceList, curatedQuery, setCuratedQuery, curatedWarnings, searchCurated, ...list }: PanelProps) {
  const { t, curatedBusy, selectedSourceIds } = list;
  return (
    <div className="prompt-import-dialog__curated">
      {showSourceList && <CuratedSourceList {...list} />}
      <div className="ui-import__search">
        <TextInput
          value={curatedQuery}
          onValueChange={setCuratedQuery}
          placeholder={t("promptLibrary.curatedSearchPlaceholder")}
          label={t("promptLibrary.curatedSearch")}
          isLabelHidden
        />
        <Button onClick={() => void searchCurated()} disabled={curatedBusy || selectedSourceIds.size === 0}>
          {curatedBusy ? t("common.loading") : t("promptLibrary.curatedSearch")}
        </Button>
      </div>
      {curatedWarnings.length > 0 ? (
        <div className="prompt-import-dialog__warning">
          {curatedWarnings.slice(0, 3).join(" · ")}
        </div>
      ) : null}
    </div>
  );
}
