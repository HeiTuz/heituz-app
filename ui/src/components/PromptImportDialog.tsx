import { PhosphorIcon } from "./icons/PhosphorIcon";
import { Button, IconButton, Modal, StatusNote } from "./ui";
import "../styles/ui-dialogs.css";
import { PromptImportCandidatePreview } from "./PromptImportCandidatePreview";
import { PromptImportSearchResults } from "./PromptImportSearchResults";
import { PromptImportSources } from "./PromptImportSources";
import { usePromptImportState } from "./PromptImportState";

type PromptImportDialogProps = {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
};

export function PromptImportDialog({ open, onClose, onImported }: PromptImportDialogProps) {
  const state = usePromptImportState({ open, onClose, onImported });
  const {
    t, candidates, selected, activeCandidateId, setActiveCandidateId, busy, error, hasResults, forceShowSources, setForceShowSources,
    toggleCandidateSelected, selectAllCandidates, clearCandidateSelection, commitSelected, importOneCandidate,
  } = state;

  return (
    <Modal open={open} labelledBy="prompt-import-title" size="xl" purpose="info" padding={0} onClose={() => onClose()}>
      <div className="ui-dialog ui-dialog--flush">
        <div className="ui-dialog__bar">
          <h2 id="prompt-import-title" className="ui-dialog__title">{t("promptLibrary.importTitle")}</h2>
          <IconButton label={t("common.close")} icon={<PhosphorIcon name="x" size={16} />} onClick={onClose} />
        </div>

        <div className="ui-dialog__scroll">
          <PromptImportSources state={state} />

          {hasResults && !forceShowSources && (
            <Button size="sm" className="prompt-import-dialog__add-source-toggle" onClick={() => setForceShowSources(true)}>
              {t("promptLibrary.addAnotherSource")}
            </Button>
          )}

          {error ? <StatusNote tone="error" className="ui-import__error">{error}</StatusNote> : null}

          <div className="prompt-import-dialog__workspace" aria-live="polite">
            <PromptImportSearchResults
              candidates={candidates}
              selectedIds={selected}
              activeCandidateId={activeCandidateId}
              busy={busy}
              onSelectCandidate={(candidate) => setActiveCandidateId(candidate.id)}
              onToggleSelected={toggleCandidateSelected}
              onSelectAll={selectAllCandidates}
              onClearSelection={clearCandidateSelection}
              onImportOne={importOneCandidate}
            />
            <PromptImportCandidatePreview
              candidate={candidates.find((candidate) => candidate.id === activeCandidateId) ?? null}
              selected={activeCandidateId ? selected.has(activeCandidateId) : false}
              disabled={busy}
              onToggleSelected={toggleCandidateSelected}
              onImportOne={importOneCandidate}
            />
          </div>
        </div>

        <div className="ui-dialog__bar ui-dialog__bar--end">
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={() => void commitSelected()} disabled={busy || selected.size === 0}>
            {busy ? t("common.loading") : t("promptLibrary.importSelected", { count: selected.size })}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
